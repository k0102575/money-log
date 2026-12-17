self.addEventListener("push", (event) => {
  let message;
  try {
    message = event.data?.json();
  } catch {
    // A visible notification is still required for a push event.
  }
  const recurring =
    message?.kind === "recurring" &&
    /^\d{4}-(0[1-9]|1[0-2])$/.test(message.month);
  const path = recurring
    ? `/recurring?month=${message.month}`
    : "/ledger/withdrawals";
  event.waitUntil(
    self.registration.showNotification("Money Log", {
      body:
        message?.kind === "test" ? "테스트 알림이에요." : "확인할 일이 있어요.",
      data: { path },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = event.notification.data?.path;
  const target = new URL(
    /^\/recurring\?month=\d{4}-(0[1-9]|1[0-2])$/.test(path)
      ? path
      : "/ledger/withdrawals",
    self.location.origin,
  );
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const exact = windows.find((client) => client.url === target.href);
      if (exact) return exact.focus();
      const current = windows.find(
        (client) => new URL(client.url).origin === target.origin,
      );
      if (current) {
        try {
          const navigated = await current.navigate(target.href);
          if (navigated) return navigated.focus();
        } catch {
          // Open the destination if the existing window cannot navigate.
        }
      }
      return self.clients.openWindow(target.href);
    })(),
  );
});
