import type { Route } from "./+types/push-subscription";
import { mutation } from "~/lib/auth.server";
import { bindings } from "~/lib/env.server";
import {
  isAppleEndpoint,
  pushConfiguration,
  sendWebPush,
  validPushKeys,
  type PushSubscriptionKeys,
} from "~/lib/web-push.server";

function error(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return error("허용되지 않은 요청입니다.", 405);
  if (Number(request.headers.get("Content-Length")) > 4096)
    return error("알림 구독 정보가 너무 큽니다.", 413);

  let form: URLSearchParams;
  try {
    const body = await request.text();
    if (body.length > 4096) return error("알림 구독 정보가 너무 큽니다.", 413);
    form = new URLSearchParams(body);
    await mutation(request, form);
  } catch (cause) {
    if (cause instanceof Response)
      return error(await cause.text(), cause.status);
    throw cause;
  }

  const endpoint = String(form.get("endpoint") ?? "");
  if (!isAppleEndpoint(endpoint))
    return error("아이폰의 알림 구독 정보를 확인해 주세요.", 400);

  const env = bindings();
  const db = env.DB;
  const key = [endpoint, env.AUTH_VERSION] as const;
  const intent = form.get("intent");
  if (intent === "status") {
    const subscription = await db
      .prepare(
        "SELECT 1 FROM push_subscriptions WHERE endpoint=? AND auth_version=?",
      )
      .bind(...key)
      .first();
    return Response.json({ enabled: Boolean(subscription) });
  }
  if (intent === "disable") {
    await db
      .prepare(
        "DELETE FROM push_subscriptions WHERE endpoint=? AND auth_version=?",
      )
      .bind(...key)
      .run();
    return Response.json({ enabled: false });
  }

  const config = pushConfiguration(env);
  if (!config) return error("서버에서 알림 설정을 준비 중이에요.", 503);

  if (intent === "enable") {
    const p256dh = String(form.get("p256dh") ?? "");
    const auth = String(form.get("auth") ?? "");
    if (!(await validPushKeys(p256dh, auth)))
      return error("아이폰의 알림 구독 키를 확인해 주세요.", 400);
    await db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint,p256dh,auth,auth_version)
        VALUES (?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET
        p256dh=excluded.p256dh,auth=excluded.auth,auth_version=excluded.auth_version`,
      )
      .bind(endpoint, p256dh, auth, env.AUTH_VERSION)
      .run();
    return Response.json({ enabled: true });
  }

  if (intent !== "test") return error("처리할 알림 작업을 확인해 주세요.", 400);
  const now = Date.now();
  const subscription = await db
    .prepare(
      `UPDATE push_subscriptions SET last_test_at=?
      WHERE endpoint=? AND auth_version=? AND last_test_at<=?
      RETURNING endpoint,p256dh,auth`,
    )
    .bind(now, ...key, now - 15_000)
    .first<PushSubscriptionKeys>();
  if (!subscription)
    return error("알림을 켰는지 확인하고 15초 뒤에 다시 시도해 주세요.", 409);

  let response: Response;
  try {
    response = await sendWebPush(config, subscription, { kind: "test" }, 60);
  } catch {
    return error("테스트 알림 전송에 실패했어요. 다시 시도해 주세요.", 502);
  }
  await response.body?.cancel();
  if (response.status === 404 || response.status === 410) {
    await db
      .prepare(
        "DELETE FROM push_subscriptions WHERE endpoint=? AND auth_version=? AND p256dh=? AND auth=?",
      )
      .bind(...key, subscription.p256dh, subscription.auth)
      .run();
    return Response.json({ enabled: false }, { status: 410 });
  }
  if (!response.ok) {
    console.warn("Apple rejected a test push.", { status: response.status });
    return error("테스트 알림 전송에 실패했어요. 다시 시도해 주세요.", 502);
  }
  return Response.json({ enabled: true });
}
