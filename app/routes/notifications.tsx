import {
  Bell,
  CalendarClock,
  ChevronRight,
  CreditCard,
  Smartphone,
} from "lucide-react";
import { Link } from "react-router";
import { FinanceHeader } from "~/components/finance-header";
import { financeDay, financeMonth } from "~/components/finance-view";
import { Button } from "~/components/ui/button";
import { requireSession } from "~/lib/auth.server";
import { bindings } from "~/lib/env.server";
import { notificationPageData } from "~/lib/notification-targets.server";
import type { Route } from "./+types/notifications";

export async function loader({ request }: Route.LoaderArgs) {
  await requireSession(request);
  const { DB, AUTH_VERSION } = bindings();
  return notificationPageData(DB, AUTH_VERSION);
}

export default function Notifications({ loaderData }: Route.ComponentProps) {
  const { upcoming, awaitingDates, subscriptions } = loaderData;
  return (
    <main className="page finance-page">
      <FinanceHeader
        title="알림"
        actions={
          <Button asChild variant="outline">
            <Link to="/">홈으로</Link>
          </Button>
        }
      />
      <div className="mx-auto grid max-w-2xl gap-5">
        <div className="flex items-center gap-2 rounded-xl border bg-card px-4 py-3 text-sm">
          <Smartphone
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span>아이폰 수신 구독</span>
          <span className="ml-auto text-muted-foreground">
            {subscriptions}개
          </span>
        </div>
        <section
          aria-labelledby="upcoming-notifications"
          className="grid gap-2"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 id="upcoming-notifications" className="text-lg font-semibold">
              예정 알림
            </h2>
            <span className="text-xs text-muted-foreground">한국 시간</span>
          </div>
          {upcoming.length ? (
            <ol className="divide-y rounded-xl border bg-card">
              {upcoming.map(({ kind, id, label, due, sendOn, href }) => {
                const deposit = kind === "recurring";
                const Icon = deposit ? CalendarClock : CreditCard;
                return (
                  <li key={`${kind}:${id}`}>
                    <Link
                      to={href}
                      className="grid min-h-16 grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2 rounded-lg px-3 py-2 hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring sm:gap-3 sm:px-4"
                    >
                      <span
                        className={`grid size-8 place-items-center rounded-lg ${deposit ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}
                      >
                        <Icon aria-hidden="true" className="size-4" />
                      </span>
                      <span className="min-w-0 break-words">
                        <span className="block text-sm font-semibold">
                          {label}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {financeDay(due)} {deposit ? "납입" : "출금 예정"}
                        </span>
                      </span>
                      <time
                        dateTime={`${sendOn}T18:00:00+09:00`}
                        className="text-right text-xs tabular-nums"
                      >
                        <span className="block font-semibold">
                          {financeDay(sendOn)}
                        </span>
                        <span className="block text-muted-foreground">
                          오후 6시
                        </span>
                      </time>
                      <ChevronRight
                        className="size-4 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                );
              })}
            </ol>
          ) : (
            <div className="flex items-center gap-2 rounded-xl border bg-card px-4 py-4 text-sm text-muted-foreground">
              <Bell className="size-4 shrink-0" aria-hidden="true" />
              예정된 알림이 없어요.
            </div>
          )}
        </section>

        {awaitingDates.length > 0 && (
          <details className="rounded-xl border bg-card px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold">
              예정일 확인 필요{" "}
              <span className="font-normal text-muted-foreground">
                {awaitingDates.length}건
              </span>
            </summary>
            <ul className="mt-2 divide-y">
              {awaitingDates.map(({ month, href }) => (
                <li key={month}>
                  <Link
                    to={href}
                    className="flex min-h-11 flex-wrap items-center gap-x-2 py-2 text-sm hover:underline"
                  >
                    <span>{financeMonth(month)} 건강보험료</span>
                    <span className="text-xs text-muted-foreground">
                      자동출금 예정일 입력
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        )}
        <details className="rounded-xl border bg-card px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold">
            알림 규칙
          </summary>
          <dl className="mt-3 grid gap-3 text-sm">
            <div>
              <dt className="font-medium">자동출금 확인</dt>
              <dd className="text-muted-foreground">
                출금 예정일 당일 오후 6시
              </dd>
            </div>
            <div>
              <dt className="font-medium">정기납입 준비</dt>
              <dd className="text-muted-foreground">납입일 전날 오후 6시</dd>
            </div>
          </dl>
        </details>
      </div>
    </main>
  );
}
