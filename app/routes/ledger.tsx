import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Link,
  redirect,
  useActionData,
  useLoaderData,
  useNavigate,
  useNavigation,
  useRouteLoaderData,
  useSearchParams,
  useSubmit,
} from "react-router";
import { DropdownMenu } from "radix-ui";
import {
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ListFilter,
  MoreHorizontal,
  Plus,
  Zap,
} from "lucide-react";
import type { Route } from "./+types/ledger";
import { FinanceHeader } from "~/components/finance-header";
import {
  financeDay,
  financeMonth,
  MoneyAmount,
  TransactionNotice,
  TransactionRow,
} from "~/components/finance-view";
import { ActionError, Field, Select } from "~/components/forms";
import { RefreshData } from "~/components/refresh-data";
import { TransactionEditor } from "~/components/transaction-editor";
import { Button } from "~/components/ui/button";
import { actionFailure } from "~/lib/actions.server";
import { mutation, requireSession } from "~/lib/auth.server";
import { today } from "~/lib/domain";
import { bindings } from "~/lib/env.server";
import {
  displayTransferCategory,
  ledgerKinds,
  ledgerStart,
  ledgerSummary,
  transferCategories,
  type Transaction,
} from "~/lib/ledger";
import { ledgerFormData, saveLedgerEntry } from "~/lib/ledger-form.server";
import { deleteTransaction, ledgerMonth } from "~/lib/ledger.server";
import { cachedPage, uncachedAction } from "~/lib/page-cache";
import type { loader as shellLoader } from "~/routes/shell";

export { shouldRevalidate } from "~/lib/revalidation";

export async function loader({ request }: Route.LoaderArgs) {
  await requireSession(request);
  const month = ledgerMonth(new URL(request.url).searchParams.get("month"));
  const { DB } = bindings();
  const lowerBound =
    month === today().slice(0, 7) ? ledgerStart : `${month}-01`;
  const [data, pending] = await Promise.all([
    ledgerFormData(DB, month),
    DB.prepare(
      `
      SELECT COUNT(*) AS count FROM (
        SELECT due_on FROM card_statements WHERE transaction_id IS NULL AND amount>0
        UNION ALL
        SELECT due_on FROM health_notices WHERE transaction_id IS NULL AND amount>0
      ) WHERE due_on>=? AND substr(due_on,1,7)<=?
    `,
    )
      .bind(lowerBound, month)
      .first<{ count: number }>(),
  ]);
  return { ...data, pendingWithdrawals: pending?.count ?? 0 };
}

export async function action({ request }: Route.ActionArgs) {
  try {
    const form = await request.formData();
    await mutation(request, form);
    const { DB } = bindings();
    if (form.get("intent") === "delete") {
      await deleteTransaction(DB, form);
      return redirect(
        `/ledger?month=${ledgerMonth(String(form.get("month") ?? ""))}`,
      );
    }
    return await saveLedgerEntry(DB, form);
  } catch (error) {
    return actionFailure(error);
  }
}

function shiftMonth(month: string, offset: number) {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 1 + offset, 1))
    .toISOString()
    .slice(0, 7);
}

function LedgerMenu({
  trigger,
  children,
}: {
  trigger: ReactNode;
  children: ReactNode;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="finance-menu"
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export default function Ledger() {
  const [notice, setNotice] = useState<{
    success: string;
    changes: string[];
  } | null>(null);
  const [adding, setAdding] = useState(false);
  const [preset, setPreset] = useState<Partial<Transaction>>();
  const [query] = useSearchParams();
  const [accountFilter, setAccountFilter] = useState(
    query.get("account") ?? "",
  );
  const selectedAccount = query.get("account") ?? "";
  useEffect(() => {
    setAccountFilter(selectedAccount);
  }, [selectedAccount]);
  const [kindFilter, setKindFilter] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const editorTrigger = useRef<HTMLElement>(null);
  const navigate = useNavigate();
  const submit = useSubmit();
  const navigation = useNavigation();
  const session = useRouteLoaderData<typeof shellLoader>("routes/shell");
  const data = useLoaderData<typeof loader>();

  const result = useActionData<typeof action>();
  const dismissedError = useRef<typeof result>(undefined);
  const { month, accounts, rows } = data;
  const editing = rows.find((row) => row.id === query.get("edit"));
  const error =
    result && result !== dismissedError.current && "error" in result
      ? result.error
      : undefined;
  const monthUrl = `/ledger?month=${month}`;
  const open = Boolean(adding || editing);

  useEffect(() => {
    if (result && "success" in result) {
      setNotice(result);
      setAdding(false);
      if (query.has("edit")) {
        void navigate(monthUrl, { replace: true, preventScrollReset: true });
      }
    }
  }, [monthUrl, navigate, query, result]);

  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    if (
      accountFilter &&
      row.account_id !== accountFilter &&
      row.destination_id !== accountFilter
    )
      continue;
    if (kindFilter && row.kind !== kindFilter) continue;
    const group = groups.get(row.occurred_on);
    if (group) group.push(row);
    else groups.set(row.occurred_on, [row]);
  }
  const count = [...groups.values()].reduce(
    (sum, group) => sum + group.length,
    0,
  );
  const totals = ledgerSummary(rows, accounts);
  const latest = today().slice(0, 7);
  const first = ledgerStart.slice(0, 7);
  const months: string[] = [];
  for (let choice = latest; choice >= first; choice = shiftMonth(choice, -1)) {
    months.push(choice);
  }
  if (!months.length) months.push(month);
  const names = new Map(accounts.map((account) => [account.id, account.alias]));
  const filterCount =
    Number(Boolean(accountFilter)) + Number(Boolean(kindFilter));
  const cma = accounts.find(
    (account) => account.account_type === "cma" && !account.archived_at,
  );
  const shortcuts: Partial<Transaction>[] = [
    ...["하나", "신한"].map((institution): Partial<Transaction> => ({
      kind: "transfer",
      category: "general",
      note: `CMA → ${institution}`,
      account_id: cma?.id,
      destination_id: accounts.find(
        (account) =>
          !account.archived_at &&
          account.institution.includes(institution) &&
          account.account_type === "checking",
      )?.id,
    })),
    { kind: "expense", category: "온누리 충전" },
    { kind: "expense", category: "카드대금" },
  ];
  const recentShortcuts = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = JSON.stringify([
      row.kind,
      row.account_id,
      row.destination_id,
      row.category,
    ]);
    if (!recentShortcuts.has(key)) recentShortcuts.set(key, row);
    if (recentShortcuts.size === 5) break;
  }

  function showMonth(next: string) {
    setNotice(null);
    void navigate(`/ledger?month=${next}`);
  }

  function add(element: HTMLElement, values?: Partial<Transaction>) {
    setNotice(null);
    dismissedError.current = result;
    editorTrigger.current = element;
    setPreset(values);
    setAdding(true);
  }

  function closeEditor() {
    setAdding(false);
    dismissedError.current = result;
    if (editing)
      void navigate(monthUrl, { replace: true, preventScrollReset: true });
  }

  function rememberTrigger(element: HTMLAnchorElement) {
    setNotice(null);
    editorTrigger.current = element;
  }

  function remove(row: (typeof rows)[number], both = false) {
    const message = both
      ? "이 거래와 연결된 거래를 모두 삭제할까요?"
      : row.linked_id
        ? "이 거래만 삭제할까요? 연결된 거래는 가계부에 남습니다."
        : "이 거래를 삭제할까요?";
    if (!window.confirm(message)) return;
    setNotice(null);
    const form = new FormData();
    form.set("csrf", session?.csrf ?? "");
    form.set("intent", "delete");
    form.set("month", month);
    form.set("transaction_id", row.id);
    form.set("version", String(row.version));
    if (row.linked_id) {
      form.set("linked_id", row.linked_id);
      form.set("linked_version", String(row.linked_version ?? ""));
      if (both) form.set("delete_linked", "yes");
    }
    void submit(form, { method: "post", preventScrollReset: true });
  }

  return (
    <main className="page finance-page">
      <FinanceHeader
        title="월별 가계부"
        actions={
          <>
            <RefreshData compact />
            <Button
              ref={addTrigger}
              className="finance-primary"
              onClick={(event) => add(event.currentTarget)}
            >
              <Plus aria-hidden="true" /> 거래 추가
            </Button>
          </>
        }
      />
      <TransactionNotice notice={notice} />
      {!open && <ActionError error={error} />}
      <TransactionEditor
        data={{ ...data, editing, preset }}
        open={open}
        close={closeEditor}
        error={error}
        restoreFocus={() =>
          (editorTrigger.current?.isConnected
            ? editorTrigger.current
            : addTrigger.current
          )?.focus()
        }
      />

      <section
        className="finance-panel finance-ledger-summary"
        aria-label="월별 집계"
      >
        <div className="finance-ledger-toolbar">
          <div className="finance-month-picker">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="이전 달"
              disabled={month <= first}
              onClick={() => showMonth(shiftMonth(month, -1))}
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Select
              value={month}
              aria-label="조회 월"
              onChange={(event) => showMonth(event.target.value)}
              options={Object.fromEntries(
                months.map((value) => [value, financeMonth(value)]),
              )}
            />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="다음 달"
              disabled={month >= latest}
              onClick={() => showMonth(shiftMonth(month, 1))}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
          <div className="finance-ledger-tools">
            {month !== latest && (
              <Button
                variant="ghost"
                className="finance-compact-button"
                onClick={() => showMonth(latest)}
              >
                이번 달
              </Button>
            )}
            <LedgerMenu
              trigger={
                <Button
                  type="button"
                  variant="outline"
                  className="finance-compact-button"
                  aria-label="CSV 다운로드"
                >
                  <Download aria-hidden="true" />
                  <span className="finance-csv-label">CSV</span>
                </Button>
              }
            >
              <DropdownMenu.Item asChild className="finance-menu-item">
                <a href={`/transactions.csv?month=${month}`} download>
                  조회 월 전체 CSV
                </a>
              </DropdownMenu.Item>
              <DropdownMenu.Item asChild className="finance-menu-item">
                <a href="/transactions.csv" download>
                  전체 CSV
                </a>
              </DropdownMenu.Item>
            </LedgerMenu>
          </div>
        </div>
        <dl className="finance-ledger-metrics">
          {[
            ["수입", totals.income],
            ["소비 지출", totals.expense],
            ["부채 상환", totals.repayment],
          ].map(([label, amount]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                <MoneyAmount value={amount} />
              </dd>
            </div>
          ))}
        </dl>
        <details className="finance-extra">
          <summary className="finance-disclosure">
            <span>
              <ChevronDown size={16} aria-hidden="true" />
              이체·순수입 상세
            </span>
          </summary>
          <dl className="finance-ledger-breakdown">
            {[
              ["수입 − 지출 − 상환", totals.net],
              ["계좌이체", totals.transfer],
              ["저축 납입", totals.saving],
              ["투자 납입", totals.investment],
            ].map(([label, amount]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <MoneyAmount value={amount} />
                </dd>
              </div>
            ))}
          </dl>
          <p className="finance-panel-note">
            입력한 거래를 기준으로 집계합니다.
          </p>
        </details>
      </section>

      {data.pendingWithdrawals > 0 ? (
        <Link
          to={`/ledger/withdrawals?month=${month}`}
          className="finance-pending"
        >
          <CalendarClock size={17} aria-hidden="true" />
          <span>
            출금 확인 <strong>{data.pendingWithdrawals}건</strong>
          </span>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      ) : (
        <Link
          to={`/ledger/withdrawals?month=${month}`}
          className="flex w-fit items-center gap-1 self-start text-sm text-muted-foreground hover:underline"
        >
          출금 확인 <ChevronRight size={14} aria-hidden="true" />
        </Link>
      )}

      {data.pendingSavings > 0 && (
        <Link to={`/recurring?month=${month}`} className="finance-pending">
          <CalendarClock size={17} aria-hidden="true" />
          <span>
            미확정 정기 납입 <strong>{data.pendingSavings}건</strong>
          </span>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      )}

      <details className="finance-panel finance-shortcuts">
        <summary className="finance-disclosure">
          <span>
            <Zap size={16} aria-hidden="true" />
            자주 쓰는 거래
          </span>
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <div>
          {shortcuts.map((item) => (
            <Button
              key={item.note ?? item.category}
              variant="outline"
              className="finance-compact-button"
              onClick={(event) => add(event.currentTarget, item)}
            >
              {item.note ?? item.category}
            </Button>
          ))}
          {[...recentShortcuts.values()].map((row) => (
            <Button
              key={row.id}
              variant="outline"
              className="finance-compact-button"
              onClick={(event) =>
                add(event.currentTarget, {
                  ...row,
                  amount_krw: undefined,
                  occurred_on: undefined,
                })
              }
            >
              {names.get(row.account_id)} ·{" "}
              {row.kind === "transfer"
                ? names.get(row.destination_id ?? "")
                : row.category || ledgerKinds[row.kind]}
            </Button>
          ))}
        </div>
      </details>

      <section
        className="finance-panel finance-ledger-list"
        aria-labelledby="ledger-list-title"
      >
        <div className="finance-section-head">
          <h2 id="ledger-list-title">
            거래 내역 <span aria-live="polite">{count}건</span>
          </h2>
          <Button
            type="button"
            variant={filterCount ? "secondary" : "outline"}
            className="finance-compact-button"
            aria-expanded={showFilters}
            aria-controls="ledger-filters"
            onClick={() => setShowFilters((value) => !value)}
          >
            <ListFilter aria-hidden="true" /> 필터
            {filterCount > 0 &&
              " · " +
                [
                  names.get(accountFilter),
                  ledgerKinds[kindFilter as keyof typeof ledgerKinds],
                ]
                  .filter(Boolean)
                  .join(" · ")}
          </Button>
        </div>
        {filterCount > 0 && (
          <p className="helper">
            상단 합계는 조회 월 전체 기준이에요. CSV에는 선택한 기간의 모든
            거래가 포함돼요.
          </p>
        )}
        <div id="ledger-filters" hidden={!showFilters}>
          <div className="finance-ledger-filters">
            <Field label="계좌">
              <Select
                value={accountFilter}
                onChange={(event) => setAccountFilter(event.target.value)}
                options={{
                  "": "모든 계좌",
                  ...Object.fromEntries(
                    accounts.map((account) => [account.id, account.alias]),
                  ),
                }}
              />
            </Field>
            <Field label="거래 종류">
              <Select
                value={kindFilter}
                onChange={(event) => setKindFilter(event.target.value)}
                options={{ "": "모든 종류", ...ledgerKinds }}
              />
            </Field>
          </div>
        </div>
        {!count && (
          <div className="finance-empty">
            <p>
              {rows.length
                ? "필터 조건에 맞는 거래가 없어요."
                : "이 달에 기록한 거래가 없어요."}
            </p>
            {rows.length > 0 && (
              <Button
                variant="ghost"
                className="finance-compact-button"
                onClick={() => {
                  setAccountFilter("");
                  setKindFilter("");
                }}
              >
                필터 초기화
              </Button>
            )}
          </div>
        )}
        {[...groups].map(([date, group]) => (
          <div key={date} className="finance-ledger-day">
            <h3>
              <time dateTime={date}>{financeDay(date)}</time>
            </h3>
            <ul className="finance-transaction-list">
              {group.map((row) => {
                const category =
                  row.kind === "transfer"
                    ? transferCategories[displayTransferCategory(row, accounts)]
                    : row.category;
                const title = row.note || category || ledgerKinds[row.kind];
                const path = [
                  names.get(row.account_id),
                  names.get(row.destination_id ?? ""),
                ]
                  .filter(Boolean)
                  .join(" → ");
                return (
                  <li key={row.id}>
                    <div className="finance-ledger-row">
                      <TransactionRow
                        row={row}
                        to={`${monthUrl}&edit=${encodeURIComponent(row.id)}`}
                        title={title}
                        detail={
                          row.note && category ? `${path} · ${category}` : path
                        }
                        onOpen={rememberTrigger}
                      />
                      <LedgerMenu
                        trigger={
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="finance-row-options"
                            aria-label={`${title} 거래 옵션`}
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </Button>
                        }
                      >
                        <DropdownMenu.Item
                          className="finance-menu-item finance-menu-danger"
                          disabled={navigation.state !== "idle"}
                          onSelect={() => remove(row)}
                        >
                          {row.linked_id ? "이 거래만 삭제" : "거래 삭제"}
                        </DropdownMenu.Item>
                        {row.linked_id && (
                          <DropdownMenu.Item
                            className="finance-menu-item finance-menu-danger"
                            disabled={navigation.state !== "idle"}
                            onSelect={() => remove(row, true)}
                          >
                            연결 거래도 삭제
                          </DropdownMenu.Item>
                        )}
                      </LedgerMenu>
                    </div>
                    {row.linked_id && row.linked_date && (
                      <Link
                        className="finance-linked-transaction"
                        to={`/ledger?month=${row.linked_date.slice(0, 7)}&edit=${encodeURIComponent(row.linked_id)}`}
                        preventScrollReset
                        onClick={(event) =>
                          rememberTrigger(event.currentTarget)
                        }
                      >
                        연결된 {row.linked_kind === "expense" ? "지출" : "이체"}{" "}
                        · {row.linked_date} ·{" "}
                        <MoneyAmount value={row.linked_amount ?? null} />
                        <ChevronRight size={14} aria-hidden="true" />
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </section>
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
