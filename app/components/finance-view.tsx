import type { ReactNode } from "react";
import { Link } from "react-router";
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  ChevronRight,
  Landmark,
} from "lucide-react";
import { ledgerKinds, type Transaction } from "~/lib/ledger";

const icons = {
  income: ArrowDownLeft,
  expense: ArrowUpRight,
  transfer: ArrowLeftRight,
  repayment: Landmark,
};

const integerFormat = new Intl.NumberFormat("ko-KR");
const dayFormat = new Intl.DateTimeFormat("ko-KR", {
  month: "long",
  day: "numeric",
  weekday: "short",
  timeZone: "UTC",
});
const monthFormat = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "long",
  timeZone: "UTC",
});

export function financeDay(date: string) {
  return dayFormat.format(new Date(`${date}T00:00:00Z`));
}

export function financeMonth(month: string) {
  return monthFormat.format(new Date(`${month}-01T00:00:00Z`));
}

export function MoneyAmount({
  value,
  sign,
}: {
  value: bigint | number | string | null;
  sign?: "+" | "−";
}) {
  if (value === null) return <span>미확인</span>;
  return (
    <span className="finance-amount">
      {sign}
      {integerFormat.format(typeof value === "string" ? BigInt(value) : value)}
      <span className="finance-currency">원</span>
    </span>
  );
}

export function FinanceSectionLink({
  to,
  children,
}: {
  to: string;
  children: ReactNode;
}) {
  return (
    <Link className="finance-section-link" to={to}>
      {children}
      <ChevronRight size={15} aria-hidden="true" />
    </Link>
  );
}

export function TransactionRow({
  row,
  to,
  title,
  detail,
  date,
  onOpen,
}: {
  row: Pick<Transaction, "kind" | "amount_krw">;
  to: string;
  title: string;
  detail?: string;
  date?: string;
  onOpen?: (element: HTMLAnchorElement) => void;
}) {
  const Icon = icons[row.kind];
  const sign =
    row.kind === "income" ? "+" : row.kind === "transfer" ? undefined : "−";
  return (
    <Link
      className="finance-transaction"
      data-kind={row.kind}
      to={to}
      preventScrollReset
      onClick={(event) => onOpen?.(event.currentTarget)}
    >
      <span className="finance-transaction-icon">
        <Icon size={17} aria-hidden="true" />
      </span>
      <span className="finance-transaction-copy">
        <span className="finance-transaction-title">{title}</span>
        {(detail || date) && (
          <span className="finance-transaction-detail">
            {detail}
            {detail && date && " · "}
            {date && <time dateTime={date}>{financeDay(date)}</time>}
          </span>
        )}
      </span>
      <span className="finance-transaction-value">
        <MoneyAmount value={row.amount_krw} sign={sign} />
        <span>{ledgerKinds[row.kind]}</span>
      </span>
    </Link>
  );
}

export function TransactionNotice({
  notice,
}: {
  notice: { success: string; changes: string[] } | null;
}) {
  if (!notice) return null;
  return (
    <div className="finance-notice" role="status">
      <p>{notice.success}</p>
      {notice.changes.length > 0 && (
        <ul>
          {notice.changes.map((change, index) => (
            <li key={index}>{change}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
