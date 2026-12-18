import type { ReactNode } from "react";
import { Wallet } from "lucide-react";
import { Link } from "react-router";
import { AccountSettings } from "~/components/account-settings";

export function MobileBrand({ actions }: { actions?: ReactNode }) {
  return (
    <div className="finance-mobile-brand">
      <Link to="/" className="finance-brand">
        <span>
          <Wallet size={17} aria-hidden="true" />
        </span>
        money log
      </Link>
      <div className="flex items-center gap-1">
        {actions}
        <AccountSettings />
      </div>
    </div>
  );
}

export function FinanceHeader({
  title,
  context,
  actions,
  mobileActions,
}: {
  title: string;
  context?: ReactNode;
  actions: ReactNode;
  mobileActions?: ReactNode;
}) {
  return (
    <header className="finance-header">
      <MobileBrand actions={mobileActions} />
      <div className="finance-header-main">
        <div>
          <h1>{title}</h1>
          {context && <p>{context}</p>}
        </div>
        <div className="finance-header-actions">{actions}</div>
      </div>
    </header>
  );
}
