import { Form, Link, useNavigation, useRouteLoaderData } from "react-router";
import type { Route } from "./+types/withdrawals";
import { ActionError } from "~/components/forms";
import { HealthWithdrawal } from "~/components/health-withdrawal";
import { PushSettings } from "~/components/push-settings";
import { FinanceHeader } from "~/components/finance-header";
import { Button } from "~/components/ui/button";
import { actionFailure } from "~/lib/actions.server";
import { mutation, requireSession } from "~/lib/auth.server";
import {
  cardStatementPage,
  confirmCardStatement,
  importCardStatements,
  reviewCardRevision,
} from "~/lib/card-statements.server";
import { won, InputError, today } from "~/lib/domain";
import { bindings } from "~/lib/env.server";
import { gmailConfigured } from "~/lib/gmail-statements.server";
import {
  confirmHealthNotice,
  healthNoticePage,
  saveHealthWithdrawalDate,
  syncHealthNotices,
} from "~/lib/health-notices.server";
import { ledgerMonth } from "~/lib/ledger.server";
import { uncachedAction } from "~/lib/page-cache";
import type { loader as shellLoader } from "./shell";

export async function loader({ request }: Route.LoaderArgs) {
  await requireSession(request);
  const env = bindings();
  const replay = import.meta.env.DEV && Boolean(env.CARD_GMAIL_REPLAY_PORT);
  const [cards, health] = await Promise.all([
    cardStatementPage(env.DB),
    healthNoticePage(env.DB),
  ]);
  return {
    ...cards,
    health,
    month: ledgerMonth(new URL(request.url).searchParams.get("month")),
    replay,
    connected: gmailConfigured(env) && Boolean(env.CARD_STATEMENT_PASSWORD),
  };
}

export async function action({ request }: Route.ActionArgs) {
  try {
    const form = await request.formData();
    await mutation(request, form);
    const env = bindings();
    switch (form.get("intent")) {
      case "import":
        const port = import.meta.env.DEV
          ? env.CARD_GMAIL_REPLAY_PORT
          : undefined;
        const request =
          port && /^\d{4,5}$/.test(port)
            ? (((input, init) => {
                const url = new URL(String(input));
                return fetch(
                  `http://127.0.0.1:${port}${url.pathname}${url.search}`,
                  init,
                );
              }) as typeof fetch)
            : undefined;
        const [cards, health] = await Promise.allSettled([
          importCardStatements(env.DB, env, request),
          syncHealthNotices(env.DB, env, request),
        ]);
        return {
          imported:
            (cards.status === "fulfilled" ? cards.value.imported : 0) +
            (health.status === "fulfilled" ? health.value.imported : 0),
          issues: [
            ...(cards.status === "fulfilled"
              ? [
                  ...cards.value.issues,
                  ...(cards.value.revisions
                    ? [
                        `정정 카드 명세서 ${cards.value.revisions}건을 확인해 주세요.`,
                      ]
                    : []),
                ]
              : ["카드 명세서를 가져오지 못했어요."]),
            ...(health.status === "fulfilled"
              ? health.value.issues
                ? [
                    `건강보험료 고지서 ${health.value.issues}건을 확인해 주세요.`,
                  ]
                : []
              : ["건강보험료 고지서를 가져오지 못했어요."]),
          ],
        };
      case "health-withdrawal-date":
        await saveHealthWithdrawalDate(env.DB, form);
        return { withdrawalDateSaved: true };
      case "confirm-health":
        await confirmHealthNotice(env.DB, form);
        return { confirmed: true };
      case "apply-revision":
      case "dismiss-revision":
        await reviewCardRevision(env.DB, form);
        return { reviewed: true };
      case "confirm":
        await confirmCardStatement(env.DB, form);
        return { confirmed: true };
      default:
        throw new InputError("처리할 작업을 확인해 주세요.");
    }
  } catch (error) {
    return actionFailure(error);
  }
}

export function clientAction({ serverAction }: Route.ClientActionArgs) {
  return uncachedAction(serverAction);
}

export default function Withdrawals({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const {
    statements,
    accounts,
    candidates,
    revisions,
    health,
    month,
    connected,
    replay,
  } = loaderData;
  const session = useRouteLoaderData<typeof shellLoader>("routes/shell");
  const busy = useNavigation().state !== "idle";
  const csrf = <input type="hidden" name="csrf" value={session?.csrf ?? ""} />;
  const imported =
    actionData && "imported" in actionData ? actionData.imported : undefined;
  const issues =
    actionData && "issues" in actionData ? (actionData.issues ?? []) : [];
  const activeAccounts = accounts.filter((account) => !account.archived_at);
  const cashManagementAccounts = activeAccounts.filter(
    (account) => account.account_type === "cma",
  );
  const defaultCma =
    cashManagementAccounts.length === 1 ? cashManagementAccounts[0] : undefined;
  const currentDate = today();
  const entries = [
    ...statements.map((row) => ({ kind: "card" as const, row })),
    ...health.notices.map((row) => ({ kind: "health" as const, row })),
  ];
  const isPending = ({ row }: (typeof entries)[number]) =>
    !row.transaction_id && row.amount > 0;
  const pending = entries
    .filter(isPending)
    .sort((left, right) => left.row.due_on.localeCompare(right.row.due_on));
  const history = entries
    .filter((entry) => !isPending(entry))
    .sort((left, right) => right.row.due_on.localeCompare(left.row.due_on));
  const accountNames = new Map(
    accounts.map((account) => [account.id, account.alias]),
  );
  function renderEntry(entry: (typeof entries)[number]) {
    if (entry.kind === "health")
      return (
        <HealthWithdrawal
          key={entry.row.billing_month}
          notice={entry.row}
          accounts={health.accounts}
          matches={health.matches}
          csrf={csrf}
          busy={busy}
        />
      );
    const statement = entry.row;
    const matches = candidates.filter(
      (row) => row.statement_id === statement.id,
    );
    const discrepancy = statement.amount !== statement.detail_total;
    const canConfirm =
      !statement.transaction_id &&
      !discrepancy &&
      !statement.revision_pending &&
      statement.amount > 0;
    const quickAccount =
      canConfirm &&
      statement.expectedWithdrawal <= currentDate &&
      !matches.length
        ? defaultCma
        : undefined;
    return (
      <article
        key={statement.id}
        id={`withdrawal-card:${statement.id}`}
        className="scroll-mt-4 grid gap-4 rounded-xl border bg-card p-4 sm:p-6"
      >
        <header className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">{statement.issuerName}</h2>
            <p className="text-sm text-muted-foreground">
              명세서 결제일 {statement.due_on}
            </p>
            {statement.expectedWithdrawal !== statement.due_on && (
              <p className="text-sm text-muted-foreground">
                출금 예정일 {statement.expectedWithdrawal}
              </p>
            )}
          </div>
          <div className="sm:text-right">
            <p className="font-semibold tabular-nums">
              {won(statement.amount)}
            </p>
            <p className="text-sm text-muted-foreground">
              {statement.transaction_id
                ? `출금 확인 · ${statement.confirmed_on} · ${won(statement.confirmed_amount ?? 0)}`
                : statement.amount === 0
                  ? "청구액 없음"
                  : statement.expectedWithdrawal > currentDate
                    ? "출금 예정"
                    : "출금 확인 대기"}
            </p>
          </div>
        </header>
        {revisions
          .filter((revision) => revision.statement_id === statement.id)
          .map((revision) => (
            <details
              key={revision.fingerprint}
              className="rounded-lg border p-3"
            >
              <summary className="cursor-pointer font-medium">
                정정 명세서 확인
              </summary>
              <p className="mt-2 text-sm">
                결제일 {statement.due_on} → {revision.due_on} · 청구액{" "}
                {won(statement.amount)} → {won(revision.amount)}
              </p>
              {statement.expectedWithdrawal !== revision.expectedWithdrawal && (
                <p className="text-sm">
                  출금 예정일 {statement.expectedWithdrawal} →{" "}
                  {revision.expectedWithdrawal}
                </p>
              )}
              <p className="text-sm">
                정정 내역 {revision.details.length}행 · 상세 결제액{" "}
                {won(revision.detail_total)}
              </p>
              <ul className="my-2 divide-y text-sm">
                {revision.details.map((row, index) => (
                  <li key={index} className="py-1 break-words">
                    {row.usedOn} · {row.merchant} · {won(row.charged)}
                  </li>
                ))}
              </ul>
              <Form method="post" className="flex flex-wrap gap-2">
                {csrf}
                <input type="hidden" name="statement_id" value={statement.id} />
                <input
                  type="hidden"
                  name="fingerprint"
                  value={revision.fingerprint}
                />
                <Button disabled={busy} name="intent" value="apply-revision">
                  정정 내용 적용
                </Button>
                <Button
                  disabled={busy}
                  variant="outline"
                  name="intent"
                  value="dismiss-revision"
                >
                  기존 명세서 유지
                </Button>
              </Form>
              {statement.transaction_id && (
                <p className="mt-2 text-sm text-muted-foreground">
                  정정을 적용해도 연결한 출금 거래는 유지돼요.
                </p>
              )}
            </details>
          ))}
        {discrepancy && (
          <p role="status">
            이용 상세의 결제액 소계는 {won(statement.detail_total)}이에요.
            명세서 청구액과 차이가 있어요.
          </p>
        )}
        {quickAccount && (
          <Form method="post" className="flex flex-wrap items-center gap-3">
            {csrf}
            <input type="hidden" name="statement_id" value={statement.id} />
            <input
              type="hidden"
              name="occurred_on"
              value={statement.expectedWithdrawal}
            />
            <input type="hidden" name="amount" value={statement.amount} />
            <input type="hidden" name="account_id" value={quickAccount.id} />
            <Button name="intent" value="confirm" disabled={busy}>
              실제 출금 확인
            </Button>
            <p className="text-sm text-muted-foreground">
              {quickAccount.alias} · {statement.expectedWithdrawal} ·{" "}
              {won(statement.amount)}
            </p>
          </Form>
        )}
        <details className="rounded-lg border p-3">
          <summary className="cursor-pointer font-medium">
            이용 상세 {statement.details.length}행
          </summary>
          <ul className="mt-3 divide-y">
            {statement.details.map((row, index) => (
              <li
                key={index}
                className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2 py-2 text-sm"
              >
                <time className="text-muted-foreground">{row.usedOn}</time>
                <span className="break-words">{row.merchant}</span>
                <span className="text-right tabular-nums">
                  {won(row.charged)}
                  {row.charged !== row.amount && (
                    <small className="block text-muted-foreground">
                      이용 {won(row.amount)}
                    </small>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </details>
        {canConfirm && (
          <>
            {matches.length > 0 && (
              <Form method="post" className="grid gap-2">
                {csrf}
                <input type="hidden" name="statement_id" value={statement.id} />
                <label htmlFor={`existing-${statement.id}`}>
                  이미 기록한 지출
                </label>
                <div className="flex flex-wrap gap-2">
                  <select
                    id={`existing-${statement.id}`}
                    name="existing_id"
                    required
                    defaultValue=""
                    className="min-h-10 min-w-0 max-w-full rounded-md border bg-background px-2"
                  >
                    <option value="" disabled>
                      기존 지출 선택
                    </option>
                    {matches.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.occurred_on} · {accountNames.get(row.account_id)} ·{" "}
                        {row.category || row.note || "지출"} ·{" "}
                        {won(row.amount_krw)}
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="outline"
                    name="intent"
                    value="confirm"
                    disabled={busy}
                  >
                    기존 거래 연결
                  </Button>
                </div>
              </Form>
            )}
            <details open={!matches.length && !quickAccount}>
              <summary className="cursor-pointer font-medium">
                {quickAccount ? "출금 정보 수정 후 확인" : "새 출금 기록"}
              </summary>
              <Form method="post" className="mt-3 grid gap-3 sm:grid-cols-3">
                {csrf}
                <input type="hidden" name="statement_id" value={statement.id} />
                <label className="grid min-w-0 gap-1">
                  실제 출금일
                  <input
                    type="date"
                    name="occurred_on"
                    required
                    max={currentDate}
                    defaultValue={
                      statement.expectedWithdrawal <= currentDate
                        ? statement.expectedWithdrawal
                        : currentDate
                    }
                    className="min-h-10 min-w-0 rounded-md border bg-background px-2"
                  />
                </label>
                <label className="grid min-w-0 gap-1">
                  실제 출금액
                  <input
                    name="amount"
                    inputMode="numeric"
                    required
                    defaultValue={statement.amount.toLocaleString("ko-KR")}
                    className="min-h-10 min-w-0 rounded-md border bg-background px-2"
                  />
                </label>
                <label className="grid min-w-0 gap-1">
                  출금 계좌
                  <select
                    name="account_id"
                    required
                    defaultValue={activeAccounts[0]?.id ?? ""}
                    className="min-h-10 min-w-0 rounded-md border bg-background px-2"
                  >
                    {!activeAccounts.length && (
                      <option value="">사용 가능한 계좌가 없어요</option>
                    )}
                    {activeAccounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.alias}
                      </option>
                    ))}
                  </select>
                </label>
                <Button
                  className="sm:justify-self-start"
                  name="intent"
                  value="confirm"
                  disabled={busy || !activeAccounts.length}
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
  return (
    <main className="page finance-page">
      <FinanceHeader
        title="출금 확인"
        context="카드대금과 건강보험료를 확인하고 실제 출금을 기록해요."
        actions={
          <Button variant="outline" asChild>
            <Link to={`/ledger?month=${month}`}>가계부로</Link>
          </Button>
        }
      />
      <PushSettings csrf={session?.csrf ?? ""} />
      {(actionData || health.blocked.length > 0) && (
        <div>
          <ActionError
            error={
              actionData && "error" in actionData ? actionData.error : undefined
            }
          />
          {imported !== undefined && (
            <div role="status" className="mt-3">
              <p>새 청구 내역 {imported}건을 가져왔어요.</p>
              {issues.map((issue) => (
                <p key={issue}>{issue}</p>
              ))}
            </div>
          )}
          {actionData && "withdrawalDateSaved" in actionData && (
            <p role="status" className="mt-3">
              자동출금 예정일을 저장했어요.
            </p>
          )}
          {actionData && "confirmed" in actionData && (
            <p role="status" className="mt-3">
              출금 거래를 확인했어요.
            </p>
          )}
          {health.blocked.map(({ status, count }) => (
            <p
              role="status"
              key={status}
              className="mt-2 text-sm text-muted-foreground"
            >
              {status === "downloaded"
                ? `저장된 건강보험료 PDF ${count}건을 확인해 주세요.`
                : `다운로드하지 못한 건강보험료 고지서가 ${count}건 있어요. 공단에서 다시 발송해 주세요.`}
            </p>
          ))}
        </div>
      )}
      <section aria-label="확인할 출금" className="grid gap-3">
        <h2 className="text-lg font-semibold">
          확인할 출금{" "}
          <span className="text-sm font-normal text-muted-foreground">
            {pending.length}건
          </span>
        </h2>
        {pending.length ? (
          pending.map(renderEntry)
        ) : (
          <p className="text-sm text-muted-foreground">확인할 출금이 없어요.</p>
        )}
      </section>
      <section aria-label="청구 내역 가져오기">
        <Form method="post" className="flex flex-wrap items-center gap-3">
          {csrf}
          <Button
            variant="outline"
            name="intent"
            value="import"
            disabled={busy || !connected}
          >
            Gmail 지금 가져오기
          </Button>
          <span className="text-sm text-muted-foreground">
            {connected
              ? replay
                ? "12월 Gmail 응답 재현"
                : "매일 오전 9시·오후 6시 자동 가져오기 (한국 시간)"
              : "Gmail 연결과 명세서 비밀번호 설정이 필요해요."}
          </span>
        </Form>
      </section>
      {history.length > 0 && (
        <details className="grid gap-3 rounded-xl border bg-card p-4">
          <summary className="cursor-pointer font-medium">
            지난 기록{" "}
            <span className="text-sm font-normal text-muted-foreground">
              {history.length}건
            </span>
          </summary>
          <div className="mt-3 grid gap-3">{history.map(renderEntry)}</div>
        </details>
      )}
    </main>
  );
}
