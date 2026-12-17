import { Form } from "react-router";
import type { ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { today, won } from "~/lib/domain";
import type { healthNoticePage } from "~/lib/health-notices.server";

type HealthData = Awaited<ReturnType<typeof healthNoticePage>>;

export function HealthWithdrawal({
  notice,
  accounts,
  matches,
  csrf,
  busy,
}: {
  notice: HealthData["notices"][number];
  accounts: HealthData["accounts"];
  matches: HealthData["matches"];
  csrf: ReactNode;
  busy: boolean;
}) {
  const cma = accounts.find((account) => account.account_type === "cma");
  const control =
    "min-h-10 min-w-0 max-w-full rounded-md border bg-background px-2";
  const possible = matches.filter(
    ({ billing_month }) => billing_month === notice.billing_month,
  );
  const id = `health-expense-${notice.billing_month}`;
  const month = (
    <input type="hidden" name="billing_month" value={notice.billing_month} />
  );
  return (
    <article
      id={`withdrawal-health:${notice.billing_month}`}
      className="scroll-mt-4 grid gap-4 rounded-xl border bg-card p-4 sm:p-6"
    >
      <header className="flex flex-wrap justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">
            {notice.billing_month} 건강보험료
          </h2>
          <p className="text-sm text-muted-foreground">
            납부기한 {notice.due_on}
          </p>
          {notice.withdrawal_on && (
            <p className="text-sm text-muted-foreground">
              자동출금 예정일 {notice.withdrawal_on}
            </p>
          )}
        </div>
        <div className="sm:text-right">
          <p className="font-semibold tabular-nums">{won(notice.amount)}</p>
          <p className="text-sm text-muted-foreground">
            {notice.transaction_id
              ? `출금 확인 · ${notice.occurred_on} · ${won(notice.amount_krw)}`
              : notice.amount === 0
                ? "납부할 금액 없음"
                : "출금 확인 대기"}
          </p>
        </div>
      </header>
      {notice.amount > 0 && !notice.transaction_id && (
        <>
          <Form method="post" className="flex flex-wrap items-end gap-2">
            {csrf}
            {month}
            <label className="grid gap-1">
              자동출금 예정일
              <input
                className={control}
                type="date"
                name="withdrawal_on"
                key={notice.withdrawal_on}
                defaultValue={notice.withdrawal_on ?? ""}
              />
            </label>
            <Button
              variant="outline"
              name="intent"
              value="health-withdrawal-date"
              disabled={busy}
            >
              예정일 저장
            </Button>
          </Form>
          {possible.length > 0 && (
            <Form method="post" className="grid gap-2">
              {csrf}
              {month}
              <label htmlFor={id}>이미 기록한 지출</label>
              <div className="flex flex-wrap gap-2">
                <select
                  id={id}
                  name="existing_id"
                  required
                  defaultValue=""
                  className={control}
                >
                  <option value="" disabled>
                    기존 지출 선택
                  </option>
                  {possible.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.occurred_on} · {row.alias} ·{" "}
                      {row.category || row.note || "지출"} ·{" "}
                      {won(row.amount_krw)}
                    </option>
                  ))}
                </select>
                <Button
                  variant="outline"
                  name="intent"
                  value="confirm-health"
                  disabled={busy}
                >
                  기존 거래 연결
                </Button>
              </div>
            </Form>
          )}
          <details open={!possible.length}>
            <summary className="cursor-pointer font-medium">
              실제 출금 기록
            </summary>
            <Form method="post" className="mt-3 grid gap-3 sm:grid-cols-3">
              {csrf}
              {month}
              <label className="grid min-w-0 gap-1">
                실제 출금일
                <input
                  className={control}
                  type="date"
                  name="occurred_on"
                  required
                  max={today()}
                  defaultValue={today()}
                />
              </label>
              <label className="grid min-w-0 gap-1">
                실제 출금액
                <input
                  className={control}
                  inputMode="numeric"
                  name="amount"
                  required
                  defaultValue={notice.amount.toLocaleString("ko-KR")}
                />
              </label>
              <label className="grid min-w-0 gap-1">
                출금 계좌
                <select
                  className={control}
                  name="account_id"
                  required
                  defaultValue={cma?.id ?? ""}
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
              </label>
              <Button
                className="sm:justify-self-start"
                name="intent"
                value="confirm-health"
                disabled={busy || !accounts.length}
              >
                실제 출금 확인
              </Button>
            </Form>
          </details>
        </>
      )}
    </article>
  );
}
