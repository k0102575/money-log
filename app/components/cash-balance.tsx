import { useRef, useState } from "react";
import { CheckCircle2, X } from "lucide-react";
import { Link } from "react-router";
import type { detail } from "~/lib/db.server";
import { balanceWon } from "~/lib/balance";
import { money, won } from "~/lib/domain";
import { ledgerKinds, ledgerStart } from "~/lib/ledger";
import { Csrf, Evidence, Field, RecordForm, Submit } from "./forms";
import { MoneyInput } from "./money-input";
import { Button } from "./ui/button";
import { Card, CardContent } from "./ui/card";
import { Input } from "./ui/input";

type AccountDetail = Awaited<ReturnType<typeof detail>>;

function BalanceCheck({
  account,
  balance,
  asOf,
  ledgerRevision,
}: AccountDetail) {
  const [value, setValue] = useState("");
  const [selection, setSelection] = useState<"interest" | "adjust" | null>(
    null,
  );
  const [reason, setReason] = useState("");
  const [precision, setPrecision] = useState("exact");
  const expected = balance?.calculated ?? null;
  let amount: number | null = null;
  try {
    amount = money(value);
  } catch {
    // Keep invalid input visible so it can be corrected.
  }
  const invalid = !!value && amount === null;
  const diff =
    expected !== null && amount !== null
      ? BigInt(amount) - BigInt(expected)
      : null;
  const different = diff !== null && diff !== 0n;
  const canRecordInterest =
    precision === "exact" &&
    account.account_type === "cma" &&
    diff !== null &&
    diff > 0n &&
    diff <= BigInt(Number.MAX_SAFE_INTEGER) &&
    asOf >= ledgerStart;
  const method =
    expected === null ? "initial" : diff === 0n ? "confirm" : selection;
  const labels = {
    initial: "초기 잔액 저장",
    confirm: "확인 완료",
    interest: diff !== null ? `이자 수입 ${balanceWon(String(diff))} 기록` : "",
    adjust: "잔액 조정 저장",
  };
  return (
    <RecordForm className="mt-5 space-y-4 border-t pt-5">
      <Csrf />
      <input type="hidden" name="intent" value="check" />
      <input type="hidden" name="version" value={account.version} />
      <input type="hidden" name="date" value={asOf} />
      <input type="hidden" name="expected" value={expected ?? ""} />
      <input type="hidden" name="ledger_revision" value={ledgerRevision} />
      <Field label={expected === null ? "초기 잔액 (원)" : "실제 잔액 (원)"}>
        <MoneyInput
          name="amount"
          autoFocus
          required
          className="h-12 text-right font-semibold tabular-nums md:text-lg"
          placeholder="0"
          aria-invalid={invalid}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !method) event.preventDefault();
          }}
          onInput={(e) => {
            setValue(e.currentTarget.value);
            setSelection(null);
            setReason("");
          }}
        />
      </Field>
      {precision !== "exact" &&
        account.account_type === "cma" &&
        diff !== null &&
        diff > 0n && (
          <p className="helper">
            이자를 기록하려면 상세 정보에서 정확도를 ‘원 단위 확인’으로 선택해
            주세요.
          </p>
        )}
      {invalid && (
        <p role="alert" className="text-sm text-destructive">
          잔액을 0원 이상의 원 단위 숫자로 입력해 주세요.
        </p>
      )}
      {diff !== null && (
        <p role="status" className="flex items-center gap-2 text-sm">
          {diff === 0n ? (
            <>
              <CheckCircle2 className="size-4 text-primary" />
              계산 잔액과 일치해요.
            </>
          ) : (
            <span>
              계산 잔액보다{" "}
              <strong className="tabular-nums">
                {balanceWon(String(diff < 0n ? -diff : diff))}
              </strong>{" "}
              {diff > 0n ? "많아요." : "적어요."}
            </span>
          )}
        </p>
      )}
      {different && !selection && (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end sm:gap-3">
          {canRecordInterest && (
            <Button
              type="button"
              size="lg"
              className="min-h-11 sm:order-last"
              onClick={() => setSelection("interest")}
            >
              이자로 기록
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="min-h-11"
            onClick={() => setSelection("adjust")}
          >
            잔액만 맞추기
          </Button>
          <p className="text-xs text-muted-foreground sm:basis-full sm:order-last">
            잔액만 맞추면 수입·지출에 포함되지 않아요. 같은 금액을 거래로도
            입력하면 두 번 반영돼요.
          </p>
          <Link
            className="flex min-h-11 items-center justify-center text-sm text-primary underline-offset-4 hover:underline sm:order-first sm:mr-auto"
            to={`/ledger?account=${encodeURIComponent(account.id)}`}
          >
            거래 내역 보기
          </Link>
        </div>
      )}
      {method === "adjust" && (
        <Field
          label="잔액 조정 사유"
          hint="차액은 수입·지출에 포함되지 않아요."
        >
          <Input
            name="reason"
            autoFocus
            required
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
            maxLength={500}
            placeholder="예: 누락된 이체"
          />
        </Field>
      )}
      {method && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
          <Submit
            key={method}
            name="method"
            value={method}
            size="lg"
            className="min-h-11 w-full sm:order-last sm:w-auto"
            disabled={
              amount === null || (method === "adjust" && !reason.trim())
            }
          >
            {labels[method]}
          </Submit>
          {selection && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => setSelection(null)}
            >
              다른 방법 선택
            </Button>
          )}
        </div>
      )}
      <Evidence
        onPrecisionChange={(value) => {
          setPrecision(value);
          setSelection(null);
        }}
        summary="상세 정보"
      >
        {expected === null && (
          <Field
            label="초기 잔액 기준일"
            hint="과거 날짜는 그날 거래가 끝난 뒤의 잔액으로 계산해요."
          >
            <Input
              type="date"
              name="initial_date"
              min={account.tracking_start_date}
              max={asOf}
              defaultValue={asOf}
              required
            />
          </Field>
        )}
      </Evidence>
    </RecordForm>
  );
}

export function CashBalance(props: AccountDetail) {
  const { account, balance, observations, recent } = props;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  function closeCheck() {
    setOpen(false);
    requestAnimationFrame(() =>
      triggerRef.current?.focus({ preventScroll: true }),
    );
  }
  const last = observations.find(
    (o) => o.metric === "cash_balance" && !o.superseded_by,
  );
  return (
    <div className="mb-6 space-y-5">
      <Card className="py-0 shadow-none">
        <CardContent className="p-5 sm:p-6">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm text-muted-foreground">계산 잔액</p>
              <p className="my-1 break-all text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl">
                {balanceWon(balance?.calculated ?? null)}
              </p>
            </div>
            {!account.archived_at &&
              (open ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-lg"
                  className="-mr-2 -mt-2 size-11 text-muted-foreground"
                  aria-label="잔액 확인 닫기"
                  onClick={closeCheck}
                >
                  <X className="size-5" />
                </Button>
              ) : (
                <Button
                  type="button"
                  ref={triggerRef}
                  size="lg"
                  className="min-h-11 self-center px-4 sm:px-6"
                  onClick={() => setOpen(true)}
                >
                  {last ? "잔액 확인" : "초기 잔액 입력"}
                </Button>
              ))}
          </div>
          {last && (
            <p className="helper mt-1">
              {last.as_of_date} 확인 잔액{" "}
              <span className="whitespace-nowrap tabular-nums">
                {won(last.amount_krw)}
              </span>
            </p>
          )}
          {balance?.partial && (
            <p className="helper mt-1">
              11월 거래 기록 시작 전 구간은 미집계입니다.
            </p>
          )}
          {open && <BalanceCheck {...props} />}
        </CardContent>
      </Card>
      <Card className="py-0 shadow-none">
        <CardContent className="p-5 sm:p-6">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">최근 거래</h2>
            <Link
              to={`/ledger?account=${encodeURIComponent(account.id)}`}
              className="text-sm text-primary"
            >
              가계부 보기
            </Link>
          </div>
          {recent.length === 0 && (
            <p className="helper py-3">아직 거래가 없어요.</p>
          )}
          {recent.map((row) => (
            <div
              key={row.id}
              className="flex items-center justify-between gap-3 border-b py-3 last:border-0 last:pb-0"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">
                  {row.label || ledgerKinds[row.kind]}
                </p>
                <p className="helper text-xs">
                  {row.date} · {ledgerKinds[row.kind]}
                </p>
              </div>
              <span
                className={`shrink-0 text-sm font-semibold tabular-nums ${BigInt(row.change) > 0n ? "text-primary" : ""}`}
              >
                {BigInt(row.change) > 0n ? "+" : ""}
                {balanceWon(row.change)}
              </span>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
