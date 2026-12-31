import { RefreshData } from "~/components/refresh-data";
import { cachedPage, uncachedAction } from "~/lib/page-cache";
import {
  financeDay,
  FinanceSectionLink,
  MoneyAmount,
  TransactionNotice,
  TransactionRow,
} from "~/components/finance-view";
import { TransactionEditor } from "~/components/transaction-editor";
export { shouldRevalidate } from "~/lib/revalidation";
import { useEffect, useRef, useState } from "react";
import { Link, useActionData, useLoaderData, useNavigate } from "react-router";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  CalendarClock,
  ChevronDown,
  CircleCheck,
  Plus,
  Wallet,
} from "lucide-react";
import type { Route } from "./+types/dashboard";
import { Button } from "~/components/ui/button";
import { FinanceHeader } from "~/components/finance-header";
import { mutation, requireSession } from "~/lib/auth.server";
import { actionFailure } from "~/lib/actions.server";
import { ledgerFormData, saveLedgerEntry } from "~/lib/ledger-form.server";
import type { Account, Observation } from "~/lib/domain";
import { today } from "~/lib/domain";
import type { Transaction } from "~/lib/ledger";
import type { SavingsRule } from "~/lib/recurring-savings";
import { dashboard } from "~/lib/dashboard";
import { bindings } from "~/lib/env.server";
import {
  displayTransferCategory,
  ledgerKinds,
  transferCategories,
} from "~/lib/ledger";
import { projectSavings } from "~/lib/recurring-savings.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireSession(request);
  const { DB } = bindings();
  const asOf = today();
  const query = new URL(request.url).searchParams;
  const result = await DB.batch([
    DB.prepare("SELECT * FROM accounts ORDER BY created_at,id"),
    DB.prepare("SELECT * FROM account_observations"),
    DB.prepare("SELECT * FROM ledger_transactions WHERE occurred_on<=?").bind(
      asOf,
    ),
    DB.prepare("SELECT * FROM recurring_savings ORDER BY effective_month DESC"),
    DB.prepare("SELECT updated_at FROM last_data_update WHERE id = 1"),
  ]);
  const rules = result[3].results as unknown as SavingsRule[];
  const lastUpdate = result[4].results[0] as
    { updated_at: string | null } | undefined;
  const data = {
    accounts: result[0].results as unknown as Account[],
    observations: result[1].results as unknown as Observation[],
    transactions: result[2].results as unknown as Transaction[],
    products: [],
    quantities: [],
    asOf,
    generatedAt: new Date().toISOString(),
  };
  const summary = dashboard(data);
  const editId = query.get("edit");
  const editMonth = data.transactions
    .find((row) => row.id === editId)
    ?.occurred_on.slice(0, 7);
  const editorMonth = editMonth ?? (query.has("add") ? summary.month : null);
  const editor = editorMonth
    ? await ledgerFormData(DB, editorMonth, data)
    : null;
  const months = new Set([
    summary.month,
    ...rules.map((rule) => rule.effective_month),
  ]);
  const first = [...months].sort()[0];
  const plans = [];
  let cursor = first;
  while (cursor <= summary.month) {
    const rows = projectSavings(
      rules,
      cursor,
      data.transactions,
      data.accounts,
    );
    plans.push(...rows.map((row) => ({ ...row, month: cursor })));
    const [year, month] = cursor.split("-").map(Number);
    cursor = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7);
  }
  return {
    ...summary,
    recent: summary.recent.map((row) => ({
      ...row,
      displayCategory:
        row.kind === "transfer"
          ? transferCategories[displayTransferCategory(row, data.accounts)]
          : row.category,
    })),
    editor,
    editing: editor?.rows.find((row) => row.id === editId),
    asOf,
    lastUpdatedAt: lastUpdate?.updated_at ?? null,
    blockedSavings: new Set(
      plans
        .filter((plan) => plan.blocked)
        .map((plan) => plan.rule.destination_id),
    ).size,
    pending: plans
      .filter((plan) => !plan.transaction && !plan.blocked)
      .map(({ rule, due, month }) => ({
        id: rule.destination_id,
        month,
        name: data.accounts.find(
          (account) => account.id === rule.destination_id,
        )?.alias,
        amount: rule.amount_krw,
        due,
      })),
  };
}

export async function action({ request }: Route.ActionArgs) {
  try {
    const form = await request.formData();
    await mutation(request, form);
    return await saveLedgerEntry(bindings().DB, form);
  } catch (error) {
    return actionFailure(error);
  }
}

const fundSeries = [
  { key: "saving", label: "적금·청약" },
  { key: "isa", label: "ISA" },
  { key: "pension", label: "연금저축·IRP" },
] as const;

const updateTimeFormat = new Intl.DateTimeFormat("ko-KR", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "Asia/Seoul",
});

const accountColors = [
  "#79cfad",
  "#82c9e1",
  "#a5b3f1",
  "#e6be78",
  "#c0d791",
  "#e8a9bf",
  "#78bcce",
  "#c0ace5",
];

function NotificationsLink({ className }: { className?: string }) {
  return (
    <Button asChild variant="outline" size="icon" className={className}>
      <Link to="/notifications" aria-label="알림">
        <Bell aria-hidden="true" />
      </Link>
    </Button>
  );
}

export default function Dashboard() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigate = useNavigate();
  const [notice, setNotice] = useState<{
    success: string;
    changes: string[];
  } | null>(null);
  const addTrigger = useRef<HTMLAnchorElement>(null);
  const editorTrigger = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (result && "success" in result) {
      setNotice(result);
      void navigate("/", { replace: true, preventScrollReset: true });
    }
  }, [navigate, result]);

  const cmas = data.balances.filter((row) => row.type === "cma");
  const hasSavings = data.monthly.some((row) =>
    fundSeries.some((series) => Number(row[series.key]) > 0),
  );
  const hasBalance = data.balances.some((row) => row.calculated !== null);
  const hasInvestment = data.investments.some((row) => row.amount !== null);
  const missing = data.missingBalances + data.missingInvestments;
  const combined = BigInt(data.totalBalance) + BigInt(data.totalInvested);
  const accounts = [
    ...data.balances.map((row) => ({ ...row, value: row.calculated })),
    ...data.investments.map((row) => ({ ...row, value: row.amount })),
  ];
  const totalPositive = accounts.reduce(
    (sum, row) => sum + Math.max(0, Number(row.value)),
    0,
  );
  const hasNegative = accounts.some((row) => Number(row.value) < 0);
  const maximum = Math.max(1, ...data.monthly.map((row) => Number(row.total)));
  const ledger = `/ledger?month=${data.month}`;
  const metrics = [
    {
      label: "수입",
      amount: data.totals.income,
      icon: ArrowDownLeft,
      kind: "income",
    },
    {
      label: "소비 지출",
      amount: data.totals.expense,
      icon: ArrowUpRight,
      kind: "expense",
    },
    {
      label: "모은 돈",
      amount: data.totals.saved,
      icon: Wallet,
      kind: "saving",
    },
  ] as const;

  function rememberTrigger(element: HTMLAnchorElement) {
    setNotice(null);
    editorTrigger.current = element;
  }

  return (
    <main className="page finance-page">
      <FinanceHeader
        title="자산 현황"
        context={<time dateTime={data.asOf}>{financeDay(data.asOf)} 기준</time>}
        mobileActions={<NotificationsLink />}
        actions={
          <>
            <RefreshData compact />
            <Button asChild className="finance-primary">
              <Link
                to="/?add=1"
                ref={addTrigger}
                preventScrollReset
                onClick={(event) => rememberTrigger(event.currentTarget)}
              >
                <Plus aria-hidden="true" /> 거래 추가
              </Link>
            </Button>
            <NotificationsLink className="finance-icon-button hidden md:inline-flex" />
          </>
        }
      />
      <TransactionNotice notice={notice} />
      <TransactionEditor
        data={
          data.editor ? { ...data.editor, editing: data.editing } : undefined
        }
        open={Boolean(data.editor && !(result && "success" in result))}
        close={() =>
          void navigate("/", { replace: true, preventScrollReset: true })
        }
        error={result && "error" in result ? result.error : undefined}
        restoreFocus={() =>
          (editorTrigger.current?.isConnected
            ? editorTrigger.current
            : addTrigger.current
          )?.focus()
        }
      />

      <section className="finance-hero" aria-labelledby="assets-title">
        <div className="finance-hero-body">
          <div className="finance-hero-total">
            <h2 id="assets-title">
              {missing > 0
                ? "확인된 잔액 · 투자 원금 소계"
                : "잔액 · 투자 원금 합계"}
            </h2>
            <p>
              <MoneyAmount
                value={hasBalance || hasInvestment ? combined : null}
              />
            </p>
          </div>
          {accounts.length > 0 ? (
            <dl className="finance-hero-split">
              <div>
                <dt>현금·저축 잔액</dt>
                <dd>
                  <MoneyAmount value={hasBalance ? data.totalBalance : null} />
                </dd>
              </div>
              <div>
                <dt>투자 순납입 원금</dt>
                <dd>
                  {data.investments.length ? (
                    <MoneyAmount
                      value={hasInvestment ? data.totalInvested : null}
                    />
                  ) : (
                    "미등록"
                  )}
                </dd>
              </div>
            </dl>
          ) : (
            <div className="finance-hero-empty">
              <p>등록한 계좌가 없어요.</p>
              <FinanceSectionLink to="/accounts/new">
                첫 계좌 등록
              </FinanceSectionLink>
            </div>
          )}
        </div>
        {accounts.length > 0 && (
          <details className="finance-asset-detail">
            <summary className="finance-disclosure">
              <span>
                <ChevronDown size={16} aria-hidden="true" /> 계좌별 구성{" "}
                <span className="finance-hero-quiet">{accounts.length}개</span>
              </span>
              {missing > 0 && (
                <span className="finance-hero-quiet">미확인 {missing}개</span>
              )}
            </summary>
            <div className="finance-asset-detail-body">
              {totalPositive > 0 && (
                <div
                  className="finance-allocation"
                  role="img"
                  aria-label="양수 금액을 기준으로 한 계좌별 구성 비율"
                >
                  {accounts.map(
                    (row, index) =>
                      Number(row.value) > 0 && (
                        <span
                          key={row.id}
                          style={{
                            flexGrow: Number(row.value) / totalPositive,
                            backgroundColor:
                              accountColors[index % accountColors.length],
                          }}
                        />
                      ),
                  )}
                </div>
              )}
              <ul>
                {accounts.map((row, index) => (
                  <li key={row.id}>
                    <Link to={`/accounts/${row.id}`}>
                      <span className="finance-asset-name">
                        <i
                          style={{
                            backgroundColor:
                              accountColors[index % accountColors.length],
                          }}
                          aria-hidden="true"
                        />
                        {row.name}
                      </span>
                      <span>
                        <MoneyAmount value={row.value} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              {(missing > 0 || data.partialBalances || hasNegative) && (
                <div className="finance-hero-quiet finance-asset-notes">
                  {data.missingBalances > 0 && (
                    <p>기준 잔액 미입력 {data.missingBalances}개</p>
                  )}
                  {data.missingInvestments > 0 && (
                    <p>
                      초기 납입·인출 기준 미확인 {data.missingInvestments}개
                    </p>
                  )}
                  {data.partialBalances && (
                    <p>
                      일부 계좌는 기준일 이후 거래 기록이 완전하지 않을 수
                      있습니다.
                    </p>
                  )}
                  {hasNegative && (
                    <p>
                      합계에는 음수도 반영됩니다. 구성 막대는 양수 금액의 비중을
                      표시합니다.
                    </p>
                  )}
                </div>
              )}
              <FinanceSectionLink to="/accounts">계좌 현황</FinanceSectionLink>
            </div>
          </details>
        )}
      </section>
      <p className="finance-update">
        마지막 데이터 업데이트{" "}
        {data.lastUpdatedAt ? (
          <time dateTime={data.lastUpdatedAt}>
            {updateTimeFormat.format(new Date(data.lastUpdatedAt))}
          </time>
        ) : (
          "기록 없음"
        )}
      </p>

      <div className="finance-dashboard-grid">
        <section className="finance-panel finance-month-flow">
          <div className="finance-section-head">
            <h2>{Number(data.month.slice(5))}월 돈의 흐름</h2>
            <FinanceSectionLink to={ledger}>가계부 보기</FinanceSectionLink>
          </div>
          <dl className="finance-flow-metrics">
            {metrics.map(({ label, amount, icon: Icon, kind }) => (
              <div key={kind} data-kind={kind}>
                <dt>
                  <span className="finance-metric-icon">
                    <Icon size={15} aria-hidden="true" />
                  </span>{" "}
                  {label}
                </dt>
                <dd>
                  <MoneyAmount value={amount} />
                </dd>
              </div>
            ))}
          </dl>
          <p className="finance-panel-note">
            모은 돈은 저축·투자 계좌 납입 합계예요.
            <span>
              부채 상환 <MoneyAmount value={data.totals.repayment} />
            </span>
          </p>
        </section>

        <section className="finance-panel finance-recent">
          <div className="finance-section-head">
            <h2>최근 거래</h2>
            <FinanceSectionLink to={ledger}>전체 보기</FinanceSectionLink>
          </div>
          {data.recent.length ? (
            <ul className="finance-transaction-list">
              {data.recent.map((row) => (
                <li key={row.id}>
                  <TransactionRow
                    row={row}
                    to={`/?edit=${encodeURIComponent(row.id)}`}
                    title={
                      row.note || row.displayCategory || ledgerKinds[row.kind]
                    }
                    detail={[row.accountName, row.destinationName]
                      .filter(Boolean)
                      .join(" → ")}
                    date={row.occurred_on}
                    onOpen={rememberTrigger}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="finance-empty">아직 기록한 거래가 없어요.</p>
          )}
        </section>
        <section className="finance-panel finance-savings-trend">
          <div className="finance-section-head">
            <div>
              <h2>매달 쌓는 돈</h2>
              {hasSavings && (
                <p>최근 {data.monthly.length || 6}개월 납입 기록</p>
              )}
            </div>
          </div>
          {hasSavings && (
            <ul className="finance-chart-legend">
              {fundSeries.map((series) => (
                <li key={series.key}>
                  <i data-series={series.key} aria-hidden="true" />
                  {series.label}
                </li>
              ))}
            </ul>
          )}
          {hasSavings ? (
            <>
              <div className="finance-trend" aria-hidden="true">
                {data.monthly.map((row) => (
                  <div key={row.month} className="finance-trend-month">
                    <div className="finance-trend-column">
                      {fundSeries.map((series) => (
                        <span
                          key={series.key}
                          data-series={series.key}
                          style={{
                            height: `${(Number(row[series.key]) / maximum) * 100}%`,
                          }}
                        />
                      ))}
                    </div>
                    <span>{Number(row.month.slice(5))}월</span>
                  </div>
                ))}
              </div>
              <details className="finance-extra">
                <summary className="finance-disclosure">
                  <span>
                    <ChevronDown size={16} aria-hidden="true" />
                    월별 금액 보기
                  </span>
                </summary>
                <ul className="finance-chart-details">
                  {data.monthly.map((row) => (
                    <li key={row.month}>
                      <p>
                        {row.month} <MoneyAmount value={row.total} />
                      </p>
                      {fundSeries.map((series) => (
                        <span key={series.key}>
                          {series.label} <MoneyAmount value={row[series.key]} />
                        </span>
                      ))}
                    </li>
                  ))}
                </ul>
              </details>
            </>
          ) : (
            <p className="finance-empty">
              아직 납입 기록이 없어요.{" "}
              <Link to="/recurring" className="underline">
                정기 납입 보기
              </Link>
            </p>
          )}
        </section>

        <section className="finance-panel finance-payments">
          <div className="finance-section-head">
            <h2>납입 확인</h2>
            <FinanceSectionLink to="/recurring">정기 납입</FinanceSectionLink>
          </div>
          {data.blockedSavings > 0 && (
            <Link className="finance-payment-alert" to="/recurring">
              계좌 변경 필요 · {data.blockedSavings}건
            </Link>
          )}
          {data.pending.length === 0 ? (
            <p className="finance-empty">
              <CircleCheck size={17} aria-hidden="true" />
              미확정 납입이 없어요.
            </p>
          ) : (
            <ul className="finance-payment-list">
              {data.pending.map((row) => (
                <li key={`${row.month}:${row.id}`}>
                  <Link to={`/recurring?month=${row.month}`}>
                    <span className="finance-transaction-icon">
                      <CalendarClock size={17} aria-hidden="true" />
                    </span>
                    <span>
                      <strong>{row.name ?? "정기 납입"}</strong>
                      <small>
                        {financeDay(row.due)} ·{" "}
                        {row.due < data.asOf ? "출금 확인 필요" : "예정"}
                      </small>
                    </span>
                    <MoneyAmount value={row.amount} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <details className="finance-panel finance-checklist">
        <summary className="finance-disclosure">
          <span>
            <ChevronDown size={16} aria-hidden="true" />
            월말 점검
          </span>
        </summary>
        <ul>
          <li>
            <FinanceSectionLink to="/recurring">
              미확정 납입 확인 · {data.pending.length}건
            </FinanceSectionLink>
          </li>
          {cmas.length > 0 && (
            <li>
              <FinanceSectionLink
                to={cmas.length === 1 ? `/accounts/${cmas[0].id}` : "/accounts"}
              >
                CMA 잔액 확인
              </FinanceSectionLink>
            </li>
          )}
          <li>
            <FinanceSectionLink to={ledger}>
              수입·지출·이체 누락 확인
            </FinanceSectionLink>
          </li>
          <li>
            <FinanceSectionLink to="/reports">보고서 만들기</FinanceSectionLink>
          </li>
        </ul>
      </details>
    </main>
  );
}

export async function clientLoader({
  request,
  serverLoader,
}: Route.ClientLoaderArgs) {
  return cachedPage(request, serverLoader);
}

export async function clientAction({ serverAction }: Route.ClientActionArgs) {
  return uncachedAction(serverAction);
}
