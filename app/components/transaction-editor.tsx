import { useRef, useState } from "react";
import { Link, useNavigation } from "react-router";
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
          row.occurred_on === date &&
          row.amount_krw === amount,
      )
    : [];
  function selectSource(value: string) {
    setSource(value);
    setCategory(undefined);
  }
  function selectDestination(value: string) {
    setDestination(value);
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
              onChange={(event) => setKind(event.target.value as typeof kind)}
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
              onChange={(event) => setDate(event.target.value)}
            />
          </Field>
        </div>
        <div className="transaction-amount-field">
          <Field label={combined ? "지출액 (원)" : "금액 (원)"}>
            <MoneyInput
              name="amount"
              placeholder="0"
              required
              defaultValue={values?.amount_krw}
              onInput={(event) =>
                setAmount(Number(event.currentTarget.value.replaceAll(",", "")))
              }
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
        {kind === "transfer" ? (
          <>
            <Field label="입금 계좌">
              <Select
                name="destination_id"
                required
                value={destination}
                onChange={(event) => selectDestination(event.target.value)}
                options={{ "": "계좌 선택", ...options }}
              />
            </Field>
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
          </>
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
        {candidates.length > 0 && (
          <Field
            label="같은 이체가 있어요"
            hint="이미 입력한 이체를 골라 연결하거나 실제로 별도 이체했다면 새 이체를 선택하세요."
          >
            <Select
              key={candidates.map((row) => row.id).join(",")}
              name="funding_choice"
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
              defaultValue=""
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
        <Submit className="finance-primary">
          {editing ? "수정 저장" : "거래 저장"}
        </Submit>
      </div>
    </RecordForm>
  );
}
