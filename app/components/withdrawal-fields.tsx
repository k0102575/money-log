import { useState } from "react";
import { today } from "~/lib/domain";
import { balanceWon } from "~/lib/balance";
import { previewBalance, type BalanceDays } from "~/lib/transaction-balance";
import { MoneyInput } from "./money-input";
import { Field } from "./forms";
import { Input } from "./ui/input";

export function withdrawalPreview(
  days: BalanceDays,
  source: string,
  date: string,
  amount: number,
) {
  return previewBalance(days, {
    kind: "expense",
    source,
    destination: "",
    date,
    amount,
    linked: false,
  });
}
export function canWithdraw(
  days: BalanceDays,
  source: string,
  date: string,
  amount: number,
) {
  const result = withdrawalPreview(days, source, date, amount);
  return !result.unknown && !result.exceeds;
}
export function WithdrawalFields({
  days,
  accounts,
  amount,
  date,
  initial,
}: {
  days: BalanceDays;
  accounts: { id: string; alias: string }[];
  amount: number;
  date: string;
  initial: string;
}) {
  const [account, setAccount] = useState(initial);
  const [day, setDay] = useState(date);
  const [value, setValue] = useState(amount);
  const preview = withdrawalPreview(
    days,
    account,
    day,
    Number.isSafeInteger(value) ? value : 0,
  );
  const error =
    !day || !account
      ? ""
      : preview.unknown
        ? "거래일 기준 잔액을 먼저 입력해 주세요."
        : preview.exceeds
          ? "출금 가능 금액을 초과했어요. 누락된 입금이나 이체를 확인해 주세요."
          : "";
  return (
    <>
      <Field label="실제 출금일">
        <Input
          type="date"
          name="occurred_on"
          required
          max={today()}
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
      </Field>
      <Field label="출금 계좌">
        <select
          name="account_id"
          required
          value={account}
          onChange={(e) => setAccount(e.target.value)}
          className="w-full min-h-10 rounded-md border bg-background px-2"
        >
          <option value="" disabled>
            계좌 선택
          </option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.alias}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="실제 출금액"
        hint={
          day && preview.max !== null
            ? `입력 가능 ${balanceWon(String(preview.max))}`
            : undefined
        }
      >
        <MoneyInput
          name="amount"
          required
          defaultValue={amount}
          onInput={(e) =>
            setValue(Number(e.currentTarget.value.replaceAll(",", "")))
          }
          ref={(node) => {
            node?.setCustomValidity(error);
          }}
          aria-invalid={!!error}
        />
        {error && (
          <span role="alert" className="text-sm text-destructive">
            {error}
          </span>
        )}
      </Field>
    </>
  );
}
