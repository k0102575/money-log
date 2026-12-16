import { useEffect, useState } from "react";
import { useRevalidator } from "react-router";
import { invalidatePages } from "~/lib/page-cache";
import { Button } from "~/components/ui/button";
import { RefreshCw } from "lucide-react";
export function RefreshData({ compact = false }: { compact?: boolean }) {
  const revalidator = useRevalidator();
  const [updated, setUpdated] = useState("");
  useEffect(() => {
    if (revalidator.state === "idle")
      setUpdated(
        new Date().toLocaleTimeString("ko-KR", {
          hour: "2-digit",
          minute: "2-digit",
        }),
      );
  }, [revalidator.state]);
  return (
    <div className="flex items-center gap-2">
      <span
        className={compact ? "sr-only" : "text-xs text-muted-foreground"}
        aria-live={compact ? "polite" : undefined}
      >
        {updated && updated + " 조회"}
      </span>
      <Button
        variant="outline"
        size="icon"
        aria-label="최신 데이터 새로고침"
        title="최신 데이터 새로고침"
        className={compact ? "finance-icon-button" : undefined}
        disabled={revalidator.state !== "idle"}
        onClick={() => {
          invalidatePages();
          revalidator.revalidate();
        }}
      >
        <RefreshCw
          className={
            revalidator.state !== "idle" ? "motion-safe:animate-spin" : ""
          }
          aria-hidden="true"
        />
      </Button>
    </div>
  );
}
