import { useEffect, useState } from "react";
import { Button } from "~/components/ui/button";

async function pushAction(
  csrf: string,
  intent: "status" | "disable",
  subscription: PushSubscription,
) {
  const body = new URLSearchParams({
    csrf,
    intent,
    endpoint: subscription.endpoint,
  });
  const response = await fetch("/push/subscription", { method: "POST", body });
  const result = (await response.json()) as {
    enabled?: boolean;
    error?: string;
  };
  if (!response.ok)
    throw new Error(result.error ?? "알림 설정을 처리하지 못했어요.");
  return Boolean(result.enabled);
}

export function PushSettings({ csrf }: { csrf: string }) {
  const [subscription, setSubscription] = useState<PushSubscription>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (
      !/iPhone/i.test(navigator.userAgent) ||
      !("serviceWorker" in navigator) ||
      (!matchMedia("(display-mode: standalone)").matches &&
        !(navigator as Navigator & { standalone?: boolean }).standalone)
    )
      return;

    let active = true;
    void navigator.serviceWorker
      .getRegistration()
      .then(async (worker) => {
        const current = await worker?.pushManager?.getSubscription();
        if (!current) return;
        if ((await pushAction(csrf, "status", current)) && active)
          setSubscription(current);
      })
      .catch(() => {
        if (active)
          setMessage("알림 상태를 불러오지 못했어요. 새로고침해 주세요.");
      });
    return () => {
      active = false;
    };
  }, [csrf]);

  async function disable() {
    if (!subscription) return;
    setBusy(true);
    setMessage("");
    try {
      await pushAction(csrf, "disable", subscription);
      setSubscription(undefined);
      await subscription.unsubscribe();
      setMessage("이 아이폰에서 알림을 껐어요.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "알림을 처리하지 못했어요.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (!subscription && !message) return null;
  return (
    <section
      className="grid gap-2 rounded-xl border bg-card p-4"
      aria-labelledby="push-settings-title"
    >
      <h2 id="push-settings-title" className="text-lg font-semibold">
        아이폰 알림
      </h2>
      {subscription && (
        <div>
          <Button
            variant="outline"
            type="button"
            disabled={busy}
            onClick={() => void disable()}
          >
            알림 끄기
          </Button>
        </div>
      )}
      {message && (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      )}
    </section>
  );
}
