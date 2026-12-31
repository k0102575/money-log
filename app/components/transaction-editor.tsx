import { useEffect, useRef, useState } from "react";
import { useBlocker, Link, useNavigation } from "react-router";
import { ArrowRight, Landmark } from "lucide-react";
import {
  ActionError,
  Csrf,
  Field,
  RecordForm,
  Select,
  Submit,
} from "~/components/forms";
import { MoneyInput } from "~/components/money-input";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "~/components/ui/sheet";
import { today, won } from "~/lib/domain";
import { balanceWon } from "~/lib/balance";
import { previewBalance } from "~/lib/transaction-balance";
import {
  displayTransferCategory,
  ledgerKinds,
  ledgerStart,
  suggestedTransferCategory,
  transferCategories,
  type Transaction,
} from "~/lib/ledger";
import type { ledgerFormData } from "~/lib/ledger-form.server";

type EditorData = Awaited<ReturnType<typeof ledgerFormData>> & {
  editing?: Transaction;
  preset?: Partial<Transaction>;
};

export function TransactionEditor({
  data,
  open,
  close,
  error,
  restoreFocus,
}: {
  data?: EditorData;
  open: boolean;
  close: () => void;
  error?: string;
  restoreFocus: () => void;
}) {
  const navigation = useNavigation();
  const submitting =
    navigation.state !== "idle" && navigation.formMethod === "POST";
  const dirty = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const blocker = useBlocker(
    ({ historyAction }) =>
      open && dirty.current && !submitting && historyAction === "POP",
  );
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (
      window.confirm(
        "작성 중인 거래를 닫을까요? 입력한 내용은 저장되지 않습니다.",
      )
    ) {
      dirty.current = false;
      blocker.proceed();
    } else blocker.reset();
  }, [blocker]);
  function dismiss() {
    if (submitting) return;
    if (
      dirty.current &&
      !window.confirm(
        "작성 중인 거래를 닫을까요? 입력한 내용은 저장되지 않습니다.",
      )
    )
      return;
    close();
  }
  return (
    <Sheet
      open={open}
      onOpenChange={(value) => {
        if (!value) dismiss();
      }}
    >
      <SheetContent
        className="transaction-editor"
        id="transaction-form"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
        onChangeCapture={() => {
          dirty.current = true;
        }}
        onOpenAutoFocus={(event) => {
          dirty.current = false;
          if (heading.current) {
            event.preventDefault();
            heading.current.focus();
          }
        }}
      >
        {data && (
          <>
            <SheetHeader className="transaction-editor-header">
              <SheetTitle ref={heading} tabIndex={-1}>
                {data.editing ? "거래 수정" : "거래 추가"}
              </SheetTitle>
              <SheetDescription>
                실제 거래일과 금액을 입력하세요.
              </SheetDescription>
            </SheetHeader>
            {error && (
              <div className="transaction-editor-error">
                <ActionError error={error} />
              </div>
            )}
            {data.editing ||
            data.accounts.some((account) => !account.archived_at) ? (
              <TransactionForm
                key={
                  data.editing
                    ? `${data.editing.id}:${data.editing.version}`
                    : data.requestKey + JSON.stringify(data.preset)
                }
                data={data}
                close={dismiss}
              />
            ) : (
              <div className="transaction-editor-empty">
                <Landmark size={22} aria-hidden="true" />
                <p>거래에 사용할 계좌를 먼저 등록해 주세요.</p>
                <Button asChild className="finance-primary">
                  <Link to="/accounts/new">
                    계좌 등록 <ArrowRight aria-hidden="true" />
                  </Link>
                </Button>
              </div>
            )}
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function TransactionForm({
  data,
  close,
}: {
  data: EditorData;
  close: () => void;
}) {
  const { accounts, editing, month, requestKey, rows } = data;
  const values = editing ?? data.preset;
  const [kind, setKind] = useState<
    Transaction["kind"] | "transfer_then_expense"
  >(values?.kind ?? "expense");
  const combined = kind === "transfer_then_expense";
  const [date, setDate] = useState(
    values?.occurred_on ??
      (today().startsWith(month) ? today() : `${month}-01`),
  );
  const [source, setSource] = useState(values?.account_id ?? "");
  const [destination, setDestination] = useState(values?.destination_id ?? "");
  const [amount, setAmount] = useState(values?.amount_krw ?? 0);
  const [category, setCategory] = useState(
    values?.kind === "transfer"
      ? displayTransferCategory(values as Transaction, accounts)
      : undefined,
  );
  const suggested = suggestedTransferCategory(
    accounts.find((account) => account.id === source),
    accounts.find((account) => account.id === destination),
  );
  const candidates = combined
    ? rows.filter(
        (row) =>
          row.kind === "transfer" &&
          row.category === "general" &&
          row.account_id === source &&
          row.destination_id === destination &&
          row.occurred_on === date,
      )
    : [];
  const amountRef = useRef<HTMLInputElement>(null);
  const [funding, setFunding] = useState("");
  const linked = candidates.some(
    (row) => row.id === funding && !row.linked_id && !row.funding_transfer_id,
  );
  const valid = Number.isSafeInteger(amount) && amount > 0;
  const preview = previewBalance(data.balanceDays, {
    kind,
    date,
    source,
    destination,
    amount: valid ? amount : 0,
    linked,
    editing,
  });
  const ready = !!source && !!date;
  const limit = preview.max;

  const warning =
    !ready || (candidates.length > 0 && !linked && funding !== "new")
      ? ""
      : preview.unknown
        ? "거래일 기준 잔액이 없어요. 계좌에서 초기 잔액을 입력해 주세요."
        : limit === 0n
          ? "출금할 잔액이 없어요."
          : preview.exceeds
            ? `최대 ${balanceWon(String(limit))}까지 입력할 수 있어요.`
            : preview.blockedAccount
              ? `${accountName(preview.blockedAccount)} 잔액이 부족해요. 기존 거래를 확인해 주세요.`
              : "";
  function accountName(id: string) {
    return accounts.find((a) => a.id === id)?.alias ?? "계좌";
  }
  function fillMaximum() {
    if (!amountRef.current || limit === null || limit <= 0n) return;
    amountRef.current.value = String(limit);
    amountRef.current.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function selectSource(value: string) {
    setSource(value);
    setFunding("");
    setCategory(undefined);
  }
  function selectDestination(value: string) {
    setDestination(value);
    setFunding("");
    setCategory(undefined);
  }
  const options = Object.fromEntries(
    accounts
      .filter(
        (account) =>
          !account.archived_at ||
          account.id === values?.account_id ||
          account.id === values?.destination_id,
      )
      .map((account) => [account.id, account.alias]),
  );
  return (
    <RecordForm className="transaction-editor-form">
      <Csrf />
      <input type="hidden" name="request_key" value={requestKey} />
      {editing && (
        <>
          <input type="hidden" name="transaction_id" value={editing.id} />
          <input type="hidden" name="version" value={editing.version} />
        </>
      )}
      <div className="transaction-editor-fields">
        <div className="transaction-field-pair">
          <Field label="거래 유형">
            <Select
              name="kind"
              options={
                editing
                  ? ledgerKinds
                  : { ...ledgerKinds, transfer_then_expense: "이체 후 지출" }
              }
              value={kind}
              onChange={(event) => {
                setFunding("");
                setKind(event.target.value as typeof kind);
              }}
            />
          </Field>
          <Field label="거래일">
            <Input
              type="date"
              name="occurred_on"
              required
              min={ledgerStart}
              max={today()}
              value={date}
              onChange={(event) => {
                setFunding("");
                setDate(event.target.value);
              }}
            />
          </Field>
        </div>
        <Field label={kind === "income" ? "입금 계좌" : "출금 계좌"}>
          <Select
            name="account_id"
            required
            value={source}
            onChange={(event) => selectSource(event.target.value)}
            options={{ "": "계좌 선택", ...options }}
          />
        </Field>
        {combined && (
          <Field
            label="지출 계좌"
            hint="출금 계좌에서 이 계좌로 이체한 뒤 지출한 것으로 기록합니다."
          >
            <Select
              name="destination_id"
              required
              value={destination}
              onChange={(event) => selectDestination(event.target.value)}
              options={{ "": "계좌 선택", ...options }}
            />
          </Field>
        )}
        {kind === "transfer" && (
          <Field
            label="입금 계좌"
            hint={
              destination &&
              source !== destination &&
              valid &&
              !warning &&
              preview.incoming !== null
                ? `입금 후 잔액 ${balanceWon(String(preview.incoming))}`
                : undefined
            }
          >
            <Select
              name="destination_id"
              required
              value={destination}
              onChange={(event) => selectDestination(event.target.value)}
              options={{ "": "계좌 선택", ...options }}
            />
          </Field>
        )}
        {candidates.length > 0 && (
          <Field
            label="같은 이체가 있어요"
            hint="이미 입력한 이체를 골라 연결하거나 실제로 별도 이체했다면 새 이체를 선택하세요."
          >
            <Select
              key={candidates.map((row) => row.id).join(",")}
              name="funding_choice"
              value={linked || funding === "new" ? funding : ""}
              onChange={(e) => {
                const choice = e.target.value;
                setFunding(choice);
                const row = candidates.find((r) => r.id === choice);
                if (row) setAmount(row.amount_krw);
              }}
              required
              options={{
                "": "기존 이체 또는 새 이체를 선택하세요",
                ...Object.fromEntries(
                  candidates
                    .filter((row) => !row.linked_id && !row.funding_transfer_id)
                    .map((row) => [
                      row.id,
                      `${row.occurred_on} · ${won(row.amount_krw)}${row.note ? " · " + row.note : ""}`,
                    ]),
                ),
                new: "별도로 보낸 새 이체 기록",
              }}
            />
          </Field>
        )}
        <div className="transaction-amount-field relative space-y-2">
          <Field label={combined ? "지출액 (원)" : "금액 (원)"}>
            <MoneyInput
              ref={amountRef}
              name="amount"
              placeholder={source ? "0" : "계좌 선택 후 입력"}
              required
              disabled={!source}
              aria-invalid={!!warning}
              aria-describedby="transaction-balance"
              className={limit !== null && limit > 0n ? "pr-20" : undefined}
              key={linked ? funding : "manual"}
              readOnly={linked}
              defaultValue={amount || undefined}
              onInput={(event) =>
                setAmount(Number(event.currentTarget.value.replaceAll(",", "")))
              }
            />
            {!linked && ready && limit !== null && limit > 0n && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="absolute right-5 top-[2.8rem] text-primary"
                onClick={fillMaximum}
              >
                전액
              </Button>
            )}
          </Field>
          <div
            id="transaction-balance"
            role="status"
            className="text-sm tabular-nums empty:hidden"
          >
            {warning && (
              <p className="font-medium text-destructive">{warning}</p>
            )}
            {ready && !warning && limit !== null && (
              <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
                <span>
                  입력 가능 <strong>{balanceWon(String(limit))}</strong>
                </span>
                {valid && preview.remaining !== null && (
                  <span>
                    거래 후{" "}
                    <strong className="text-primary">
                      {balanceWon(String(preview.remaining))}
                    </strong>
                  </span>
                )}
              </div>
            )}
            {ready && limit !== null && preview.limitingDate !== date && (
              <p className="helper">{preview.limitingDate} 마감 잔액 기준</p>
            )}
            {ready && preview.excluded && (
              <p className="helper">
                이 날짜의 거래는 확인 잔액에 이미 포함돼요.
              </p>
            )}
            {ready && preview.debit && limit === null && !warning && (
              <p className="helper">
                투자 계좌는 출금 가능 잔액을 계산할 수 없어요.
              </p>
            )}
            {ready && linked && (
              <p className="helper">
                기존 이체를 연결해 {accountName(destination)}에서만 지출해요.
              </p>
            )}
          </div>
        </div>
        {kind === "transfer" ? (
          <Field label="이체 목적">
            <Select
              name="transfer_category"
              options={
                suggested === "general"
                  ? { general: transferCategories.general }
                  : {
                      general: transferCategories.general,
                      [suggested]: transferCategories[suggested],
                    }
              }
              value={category ?? suggested}
              onChange={(event) =>
                setCategory(
                  event.target.value as keyof typeof transferCategories,
                )
              }
            />
          </Field>
        ) : (
          <Field label="분류 (선택)">
            <Input
              name="category"
              maxLength={40}
              placeholder="예: 급여, 식비, 온누리 충전"
              defaultValue={values?.kind !== "transfer" ? values?.category : ""}
            />
          </Field>
        )}
        <Field label="메모 (선택)">
          <Input name="note" maxLength={300} defaultValue={values?.note} />
        </Field>
        {(kind === "expense" || combined) && (
          <details className="finance-extra">
            <summary className="finance-disclosure">
              카드·온누리 기록 기준
            </summary>
            <p className="helper">
              온누리는 실제 충전 출금액을 기록하세요. 카드대금을 지출로
              기록했다면 개별 카드 사용액은 중복해서 입력하지 마세요.
            </p>
          </details>
        )}
      </div>
      <div className="transaction-editor-footer">
        <Button type="button" variant="outline" onClick={close}>
          취소
        </Button>
        <Submit
          className="finance-primary"
          disabled={
            !ready ||
            !valid ||
            (candidates.length > 0 && !linked && funding !== "new") ||
            !!warning ||
            ((kind === "transfer" || combined) &&
              (!destination || source === destination))
          }
        >
          {editing ? "수정 저장" : "거래 저장"}
        </Submit>
      </div>
    </RecordForm>
  );
}
