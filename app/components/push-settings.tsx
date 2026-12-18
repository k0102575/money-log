import { useEffect, useState } from "react";
import { Button } from "~/components/ui/button";

async function pushAction(
  csrf: string,
  intent: "status" | "enable" | "disable" | "test",
  subscription: PushSubscription,
) {
  const body = new URLSearchParams({
    csrf,
    intent,
    endpoint: subscription.endpoint,
  });
  if (intent === "enable") {
    const { keys } = subscription.toJSON();
    if (!keys?.p256dh || !keys.auth)
      throw new Error("아이폰의 알림 구독 키를 확인해 주세요.");
    body.set("p256dh", keys.p256dh);
    body.set("auth", keys.auth);
  }
  const response = await fetch("/push/subscription", { method: "POST", body });
  const result = (await response.json()) as {
    enabled?: boolean;
    error?: string;
  };
  if (response.status === 410) return false;
  if (!response.ok)
    throw new Error(result.error ?? "알림 설정을 처리하지 못했어요.");
  return Boolean(result.enabled);
}

export function PushSettings({
  csrf,
  publicKey,
}: {
  csrf: string;
  publicKey?: string;
}) {
  const [supported, setSupported] = useState(false);
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>();
  const [localSubscription, setLocalSubscription] =
    useState<PushSubscription>();
  const [subscription, setSubscription] = useState<PushSubscription>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (
      !/iPhone/i.test(navigator.userAgent) ||
      !("serviceWorker" in navigator) ||
      !("PushManager" in window) ||
      !("Notification" in window) ||
      (!matchMedia("(display-mode: standalone)").matches &&
        !(navigator as Navigator & { standalone?: boolean }).standalone)
    )
      return;

    let active = true;
    setSupported(true);
    setRegistration(undefined);
    async function prepare() {
      const worker = publicKey
        ? await navigator.serviceWorker
            .register("/push-worker.js")
            .then(() => navigator.serviceWorker.ready)
        : await navigator.serviceWorker.getRegistration();
      const current = await worker?.pushManager.getSubscription();
      const enabled = current && (await pushAction(csrf, "status", current));
      if (active) {
        setRegistration(worker);
        setLocalSubscription(current ?? undefined);
        setSubscription(enabled ? current : undefined);
      }
    }
    void prepare().catch(() => {
      if (active)
        setMessage("알림 상태를 불러오지 못했어요. 새로고침해 주세요.");
    });
    return () => {
      active = false;
    };
  }, [csrf, publicKey]);

  async function change(intent: "enable" | "disable" | "test") {
    setBusy(true);
    setMessage("");
    try {
      if (intent === "enable" && publicKey && registration) {
        if (Notification.permission === "denied")
          throw new Error("아이폰 설정에서 알림 권한을 허용해 주세요.");
        const applicationServerKey = Uint8Array.from(
          atob(publicKey.replace(/-/g, "+").replace(/_/g, "/") + "="),
          (char) => char.charCodeAt(0),
        );
        const existingKey = localSubscription?.options.applicationServerKey;
        const matchesKey =
          existingKey &&
          existingKey.byteLength === applicationServerKey.byteLength &&
          new Uint8Array(existingKey).every(
            (byte, index) => byte === applicationServerKey[index],
          );
        if (localSubscription && !matchesKey) {
          await pushAction(csrf, "disable", localSubscription);
          await localSubscription.unsubscribe();
          setLocalSubscription(undefined);
          setSubscription(undefined);
          setMessage(
            "이전 알림 구독을 정리했어요. 알림 켜기를 다시 눌러 주세요.",
          );
          return;
        }
        // Subscribe directly from the button's user gesture. The browser prompts for permission.
        const current =
          localSubscription ??
          (await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey,
          }));
        setLocalSubscription(current);
        await pushAction(csrf, "enable", current);
        setSubscription(current);
        setMessage("이 아이폰에서 알림을 켰어요.");
      } else if (subscription && intent === "disable") {
        await pushAction(csrf, "disable", subscription);
        setSubscription(undefined);
        await subscription.unsubscribe();
        setLocalSubscription(undefined);
        setMessage("이 아이폰에서 알림을 껐어요.");
      } else if (subscription && intent === "test") {
        if (await pushAction(csrf, "test", subscription)) {
          setMessage("테스트 알림을 보냈어요.");
        } else {
          setSubscription(undefined);
          await subscription.unsubscribe();
          setLocalSubscription(undefined);
          setMessage("구독이 만료됐어요. 알림을 다시 켜 주세요.");
        }
      }
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "알림을 처리하지 못했어요.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (!supported) return null;
  return (
    <section
      className="grid gap-2 rounded-xl border bg-card p-4"
      aria-labelledby="push-settings-title"
    >
      <h2 id="push-settings-title" className="text-lg font-semibold">
        아이폰 알림
      </h2>
      <div className="flex flex-wrap gap-2">
        {subscription ? (
          <>
            <Button
              variant="outline"
              type="button"
              disabled={busy || !publicKey}
              onClick={() => void change("test")}
            >
              테스트 알림
            </Button>
            <Button
              variant="outline"
              type="button"
              disabled={busy}
              onClick={() => void change("disable")}
            >
              알림 끄기
            </Button>
          </>
        ) : (
          <Button
            variant="outline"
            type="button"
            disabled={busy || !registration || !publicKey}
            onClick={() => void change("enable")}
          >
            알림 켜기
          </Button>
        )}
      </div>
      {!publicKey && (
        <p className="text-sm text-muted-foreground">
          서버에서 알림 설정을 준비 중이에요.
        </p>
      )}
      {message && (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      )}
    </section>
  );
}
