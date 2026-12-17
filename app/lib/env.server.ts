import { env } from "cloudflare:workers";
export function bindings() {
  return env as unknown as {
    DB: D1Database;
    PASSWORD_HASH?: string;
    AUTH_VERSION: string;
    APP_ORIGIN?: string;
    GMAIL_CLIENT_ID?: string;
    GMAIL_CLIENT_SECRET?: string;
    GMAIL_REFRESH_TOKEN?: string;
    CARD_STATEMENT_PASSWORD?: string;
    CARD_GMAIL_REPLAY_PORT?: string;
    PUSH_VAPID_JWK?: string;
    HEALTH_WITHDRAWAL_DAY?: string;
  };
}
