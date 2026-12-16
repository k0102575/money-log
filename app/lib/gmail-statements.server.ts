import { InputError } from "./domain.ts";
import { extractGmailAttachments } from "./card-statement.ts";

export type GmailSettings = {
  GMAIL_CLIENT_ID?: string;
  GMAIL_CLIENT_SECRET?: string;
  GMAIL_REFRESH_TOKEN?: string;
};

export function gmailConfigured(env: GmailSettings) {
  return Boolean(
    env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET && env.GMAIL_REFRESH_TOKEN,
  );
}

export async function readGmailLabel(
  env: GmailSettings,
  labelName: string,
  request = fetch,
  importedIds?: ReadonlySet<string>,
) {
  if (
    !env.GMAIL_CLIENT_ID ||
    !env.GMAIL_CLIENT_SECRET ||
    !env.GMAIL_REFRESH_TOKEN
  )
    throw new InputError("Money Log의 Gmail 연결이 설정되어 있지 않습니다.");
  const auth = await request("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: env.GMAIL_CLIENT_ID,
      client_secret: env.GMAIL_CLIENT_SECRET,
      refresh_token: env.GMAIL_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  if (!auth.ok) throw new InputError("Gmail 인증을 갱신하지 못했습니다.");
  const { access_token } = await auth.json<{ access_token?: string }>();
  if (!access_token)
    throw new InputError("Gmail 인증 응답을 확인할 수 없습니다.");

  async function get<T>(path: string) {
    const response = await request(
      "https://gmail.googleapis.com/gmail/v1/users/me/" + path,
      {
        headers: { Authorization: `Bearer ${access_token}` },
      },
    );
    if (!response.ok)
      throw new InputError("Gmail에서 명세서를 읽지 못했습니다.");
    return response.json<T>();
  }

  const { labels } = await get<{ labels?: { id: string; name: string }[] }>(
    "labels",
  );
  const label = labels?.find((entry) => entry.name === labelName);
  if (!label)
    throw new InputError(`연결된 Gmail에 ${labelName} 라벨이 없습니다.`);

  const messages: { id: string; raw: string }[] = [];
  let pageToken: string | undefined;
  do {
    const query = new URLSearchParams({ labelIds: label.id, maxResults: "50" });
    if (pageToken) query.set("pageToken", pageToken);
    const page = await get<{
      messages?: { id: string }[];
      nextPageToken?: string;
    }>(`messages?${query}`);
    for (const { id } of page.messages ?? []) {
      if (importedIds?.has(id)) continue;
      const { raw } = await get<{ raw?: string }>(
        `messages/${encodeURIComponent(id)}?format=raw`,
      );
      if (!raw) throw new InputError("Gmail 명세서 원본을 확인할 수 없습니다.");
      messages.push({ id, raw });
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return messages;
}

export async function readGmailStatements(
  env: GmailSettings,
  request = fetch,
  importedIds?: ReadonlySet<string>,
) {
  const messages = await readGmailLabel(
    env,
    "카드명세서",
    request,
    importedIds,
  );
  return messages.map(({ id, raw }) => ({
    id,
    files: extractGmailAttachments(raw),
  }));
}
