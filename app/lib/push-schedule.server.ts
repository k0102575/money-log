import {
  pendingSavings,
  withdrawalTargets,
} from "./notification-targets.server.ts";
import { savingsPageData } from "./recurring-savings.server.ts";
import {
  pushConfiguration,
  sendWebPush,
  type PushMessage,
  type PushSettings,
  type PushSubscriptionKeys,
} from "./web-push.server.ts";

export type ScheduledPushSettings = PushSettings & {
  DB: D1Database;
  PUSH_SCHEDULE_ENABLED?: string;
};

export function eveningDates(scheduledTime: number) {
  const local = new Date(scheduledTime + 9 * 3_600_000);
  if (local.getUTCHours() !== 18 || local.getUTCMinutes() !== 0) return;
  return {
    today: local.toISOString().slice(0, 10),
    tomorrow: new Date(local.getTime() + 86_400_000).toISOString().slice(0, 10),
  };
}

async function recurringTargets(db: D1Database, date: string) {
  const { plans } = await savingsPageData(db, date.slice(0, 7));
  return plans
    .filter((plan) => plan.due === date && pendingSavings(plan))
    .map(({ rule }) => rule.destination_id);
}

async function sendScheduled(
  env: ScheduledPushSettings,
  config: NonNullable<ReturnType<typeof pushConfiguration>>,
  kind: "withdrawal" | "recurring",
  due: string,
  targets: string[],
  request: typeof fetch,
) {
  if (!targets.length) return;
  const db = env.DB;
  const { results: subscriptions } = await db
    .prepare(
      "SELECT endpoint,p256dh,auth FROM push_subscriptions WHERE auth_version=?",
    )
    .bind(env.AUTH_VERSION)
    .all<PushSubscriptionKeys>();
  const message: PushMessage =
    kind === "recurring" ? { kind, month: due.slice(0, 7) } : { kind };

  let failures = 0;
  for (const subscription of subscriptions) {
    const { endpoint, p256dh, auth } = subscription;
    const claims = await db.batch(
      targets.map((target) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO push_deliveries (endpoint,kind,target_id,due_on)
          SELECT endpoint,?,?,? FROM push_subscriptions
          WHERE endpoint=? AND auth_version=? AND p256dh=? AND auth=?
          RETURNING target_id`,
          )
          .bind(kind, target, due, endpoint, env.AUTH_VERSION, p256dh, auth),
      ),
    );
    const claimed = claims.flatMap(({ results }) =>
      (results as { target_id: string }[]).map(({ target_id }) => target_id),
    );
    if (!claimed.length) continue;

    let response: Response;
    try {
      response = await sendWebPush(
        config,
        subscription,
        message,
        6 * 3600,
        request,
      );
    } catch {
      // Delivery is unknown after a transport failure. Keep the claim to avoid a duplicate.
      failures++;
      continue;
    }
    await response.body?.cancel();
    if (response.ok) continue;
    if (response.status === 404 || response.status === 410) {
      await db
        .prepare(
          "DELETE FROM push_subscriptions WHERE endpoint=? AND auth_version=? AND p256dh=? AND auth=?",
        )
        .bind(endpoint, env.AUTH_VERSION, p256dh, auth)
        .run();
      continue;
    }
    // Apple explicitly rejected the push, so a later attempt can claim these targets.
    await db.batch(
      claimed.map((target) =>
        db
          .prepare(
            `DELETE FROM push_deliveries
          WHERE endpoint=? AND kind=? AND target_id=? AND due_on=?`,
          )
          .bind(endpoint, kind, target, due),
      ),
    );
    failures++;
  }
  if (failures)
    throw new Error(`${kind} push failed for ${failures} subscription(s).`);
}

export function scheduledJobs(
  env: ScheduledPushSettings,
  scheduledTime: number,
  syncGmail: () => Promise<void>,
  request = fetch,
) {
  const gmail = syncGmail();
  const dates = eveningDates(scheduledTime);
  const config =
    env.PUSH_SCHEDULE_ENABLED === "1" && dates && pushConfiguration(env);
  if (!config || !dates) return [{ name: "gmail", job: gmail }];
  const { today, tomorrow } = dates;
  return [
    { name: "gmail", job: gmail },
    {
      name: "recurring",
      job: recurringTargets(env.DB, tomorrow).then((targets) =>
        sendScheduled(env, config, "recurring", tomorrow, targets, request),
      ),
    },
    {
      name: "withdrawal",
      job: Promise.allSettled([gmail])
        .then(() => withdrawalTargets(env.DB, today, today))
        .then((targets) =>
          sendScheduled(
            env,
            config,
            "withdrawal",
            today,
            targets.map(({ id }) => id),
            request,
          ),
        ),
    },
  ];
}
