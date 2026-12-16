import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { resolve } from "node:path";

const scope = "https://www.googleapis.com/auth/gmail.readonly";

async function main() {
  const [path, expectedEmail] = process.argv.slice(2);
  if (!path || !expectedEmail) {
    console.log(
      "사용법: node scripts/gmail-oauth-local.mjs <다운로드한 Desktop app JSON 경로> <Gmail 주소>",
    );
    return;
  }
  const { installed } = JSON.parse(await readFile(path, "utf8"));
  if (!installed?.client_id || !installed?.client_secret)
    throw new Error(
      "Google Cloud에서 다운로드한 Desktop app 클라이언트 JSON이 필요합니다.",
    );

  const envPath = resolve(".dev.vars");
  const previous = await readFile(envPath, "utf8");
  if (!/^CARD_STATEMENT_PASSWORD\s*=\s*["']?[^"'\s]+/m.test(previous))
    throw new Error(
      ".dev.vars에 CARD_STATEMENT_PASSWORD를 로컬에서 먼저 설정해 주세요.",
    );

  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  let receive;
  const callback = new Promise((resolveCallback) => {
    receive = resolveCallback;
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const returnedState = Buffer.from(url.searchParams.get("state") ?? "");
    const expectedState = Buffer.from(state);
    if (
      url.pathname !== "/oauth" ||
      returnedState.length !== expectedState.length ||
      !timingSafeEqual(returnedState, expectedState)
    ) {
      response.writeHead(404).end();
      return;
    }
    response
      .writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      })
      .end("Money Log 요청을 받았습니다. 터미널에서 연결 결과를 확인하세요.");
    receive(url.searchParams.get("code"));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const redirect = `http://127.0.0.1:${server.address().port}/oauth`;
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: installed.client_id,
    redirect_uri: redirect,
    response_type: "code",
    scope,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent select_account",
    login_hint: expectedEmail,
  }).toString();
  console.log(
    "아래 주소를 브라우저에서 열고 해당 Gmail 계정으로 승인하세요.\n" + url,
  );
  let timer;
  try {
    const code = await Promise.race([
      callback,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("승인 대기 시간이 지났습니다.")),
          180_000,
        );
      }),
    ]);
    if (!code) throw new Error("Gmail 승인이 취소되었습니다.");
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: installed.client_id,
        client_secret: installed.client_secret,
        redirect_uri: redirect,
        grant_type: "authorization_code",
        code_verifier: verifier,
        code,
      }),
    });
    if (!response.ok)
      throw new Error(`Google 토큰 발급 실패 (${response.status})`);
    const { access_token, refresh_token } = await response.json();
    if (!access_token || !refresh_token)
      throw new Error("읽기 권한과 갱신 토큰을 받지 못했습니다.");

    async function gmail(path) {
      const result = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/${path}`,
        {
          headers: { Authorization: `Bearer ${access_token}` },
        },
      );
      if (!result.ok)
        throw new Error(
          `Gmail API 요청 실패 (${result.status}). Gmail API 활성화를 확인하세요.`,
        );
      return result.json();
    }
    const profile = await gmail("profile");
    if (profile.emailAddress?.toLowerCase() !== expectedEmail.toLowerCase())
      throw new Error("승인한 계정이 요청한 Gmail 주소와 다릅니다.");
    const { labels } = await gmail("labels");
    if (!labels?.some(({ name }) => name === "카드명세서"))
      throw new Error("승인한 계정에서 카드명세서 라벨을 찾지 못했습니다.");

    const values = {
      GMAIL_CLIENT_ID: installed.client_id,
      GMAIL_CLIENT_SECRET: installed.client_secret,
      GMAIL_REFRESH_TOKEN: refresh_token,
    };
    const keys = new Set([...Object.keys(values), "CARD_GMAIL_REPLAY_PORT"]);
    const kept = previous
      .split(/\r?\n/)
      .filter(
        (line) => !keys.has(line.match(/^\s*(?:export\s+)?(\w+)\s*=/)?.[1]),
      )
      .join("\n")
      .trimEnd();
    const temporary = `${envPath}.${randomBytes(8).toString("hex")}`;
    await writeFile(
      temporary,
      kept +
        "\n" +
        Object.entries(values)
          .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
          .join("\n") +
        "\n",
      { mode: 0o600, flag: "wx" },
    );
    await rename(temporary, envPath);
    console.log(
      "대상 Gmail 계정과 카드명세서 라벨 확인 완료. .dev.vars를 갱신했습니다. 로컬 서버를 재시작하세요.",
    );
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Gmail 연결에 실패했습니다.",
  );
  process.exitCode = 1;
});
