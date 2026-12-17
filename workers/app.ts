import { requestSessions } from "../app/lib/request-session.server";
import { createRequestHandler } from "react-router";
import { syncCardStatements } from "../app/lib/card-statements.server";
import { syncHealthNotices } from "../app/lib/health-notices.server";
import { gmailConfigured } from "../app/lib/gmail-statements.server";
import {
  scheduledJobs,
  type ScheduledPushSettings,
} from "../app/lib/push-schedule.server";
const robotsTag = "noindex, nofollow";
const handle = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);
async function syncGmail(env: Env) {
  if (!gmailConfigured(env) || !env.CARD_STATEMENT_PASSWORD) {
    console.warn("Card statement sync skipped: Gmail bindings are missing.");
    return;
  }
  const [cards, health] = await Promise.allSettled([
    syncCardStatements(env.DB, env),
    syncHealthNotices(env.DB, env),
  ]);
  if (cards.status === "fulfilled") {
    const { imported, revisions, issues } = cards.value;
    console.info("Card statement sync finished.", {
      imported,
      revisions,
      issues: issues.length,
    });
  }
  if (health.status === "fulfilled")
    console.info("Health insurance notice sync finished.", health.value);
  if (cards.status === "rejected" || health.status === "rejected")
    throw new Error(
      `Gmail sync failed: cards=${cards.status}, health=${health.status}`,
    );
}

export default {
  async scheduled(controller, env) {
    const jobs = scheduledJobs(env, controller.scheduledTime, () =>
      syncGmail(env),
    );
    const results = await Promise.allSettled(jobs.map(({ job }) => job));
    const failures = jobs.filter((_, i) => results[i].status === "rejected");
    if (failures.length) {
      for (const result of results)
        if (result.status === "rejected") console.error(result.reason);
      throw new Error(
        `Scheduled jobs failed: ${failures.map(({ name }) => name).join(", ")}`,
      );
    }
  },
  async fetch(request) {
    try {
      const response = await requestSessions.run(new Map(), () =>
        handle(request),
      );
      const headers = new Headers(response.headers);
      headers.set("X-Robots-Tag", robotsTag);
      headers.set("Cache-Control", "private, no-store");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Referrer-Policy", "same-origin");
      headers.set("X-Frame-Options", "DENY");
      headers.set(
        "Permissions-Policy",
        "camera=(), microphone=(), geolocation=()",
      );
      headers.set(
        "Content-Security-Policy",
        "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
      );
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch {
      return new Response(
        "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.",
        {
          status: 500,
          headers: { "Cache-Control": "no-store", "X-Robots-Tag": robotsTag },
        },
      );
    }
  },
} satisfies ExportedHandler<Env & ScheduledPushSettings>;
