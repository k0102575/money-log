import { nextKoreanBankDay } from "./korean-bank-days.ts";
import { decryptSeedCbc } from "./seed.ts";

export type CardIssuer = "woori" | "hyundai";
export type CardDetail = {
  usedOn: string;
  merchant: string;
  amount: number;
  charged: number;
};
export type CardStatement = {
  issuer: CardIssuer;
  dueOn: string;
  withdrawalOn: string | null;
  amount: number;
  details: CardDetail[];
  detailTotal: number;
};

const decoder = new TextDecoder("utf-8", { fatal: true });

export function decodeBase64(value: string) {
  return Uint8Array.from(
    atob(value.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "")),
    (character) => character.charCodeAt(0),
  );
}

async function unlock(bytes: Uint8Array, password: string) {
  // The container's assignments are ASCII even when the outer HTML uses EUC-KR.
  const source = new TextDecoder().decode(bytes);
  const blocks = [
    ...source.matchAll(/\bs\[(\d+)\]\s*=\s*"([A-Za-z0-9+/=]+)"\s*;/g),
  ];
  if (
    !blocks.length ||
    blocks.some((block, index) => Number(block[1]) !== index)
  )
    throw new Error("지원하지 않는 보안 명세서 형식입니다.");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(password),
  );
  const iv = new Uint8Array(digest).subarray(0, 16);
  const key = new Uint8Array(
    await crypto.subtle.digest("SHA-256", digest),
  ).subarray(0, 16);
  const stream = new TextDecoder("utf-8", { fatal: true });
  try {
    const content = blocks.map((block) => {
      const plaintext = decryptSeedCbc(
        decodeBase64(block[2]).subarray(16),
        key,
        iv,
      );
      if (
        plaintext.length < 16 ||
        !plaintext.subarray(0, 16).every((byte, index) => byte === key[index])
      )
        throw new Error("Invalid password");
      return stream.decode(plaintext.subarray(16), { stream: true });
    });
    return content.join("") + stream.decode();
  } catch {
    throw new Error(
      "명세서 잠금을 풀지 못했습니다. 비밀번호와 파일 형식을 확인해 주세요.",
    );
  }
}

function visible(html: string) {
  return html
    .replace(
      /<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>/gi,
      "",
    )
    .replace(/<[^>]+>|&nbsp;|&#160;/gi, " ")
    .replace(
      /&amp;|&lt;|&gt;|&quot;|&#39;/g,
      (entity) =>
        ({
          "&amp;": "&",
          "&lt;": "<",
          "&gt;": ">",
          "&quot;": '"',
          "&#39;": "'",
        })[entity] ?? entity,
    )
    .replace(/\s+/g, " ")
    .trim();
}

function won(value: string | undefined) {
  return value && /^-?[\d,]+\s*원?$/.test(value)
    ? Number(value.replace(/[,원]/g, ""))
    : NaN;
}

export function cardWithdrawalDate(dueOn: string, withdrawalOn: string | null) {
  return withdrawalOn ?? nextKoreanBankDay(dueOn);
}

export function statementWithdrawalDate(text: string, dueOn: string) {
  const dates = new Set<string>();
  const [dueYear, dueMonth] = dueOn.split("-").map(Number);
  const dueTime = Date.parse(dueOn);
  const labels =
    /(?:실제\s*)?(?:(?:자동\s*)?(?:출금|인출)\s*(?:예정\s*)?|자동\s*이체\s*(?:예정\s*)?|(?:이체|납부)\s*예정\s*)(?:일자|일)\s*[:：]?\s*/g;
  for (const label of text.matchAll(labels)) {
    const after = text.slice(label.index + label[0].length);
    const absolute =
      /^(20\d{2})\s*(?:년|[./-])\s*(\d{1,2})\s*(?:월|[./-])\s*(\d{1,2})(?!\d)/.exec(
        after,
      );
    const partial = /^(\d{1,2})\s*(?:월|[./-])\s*(\d{1,2})(?!\d)/.exec(after);
    const dayOnly = /^(\d{1,2})\s*일/.exec(after);
    const candidates = absolute
      ? [[Number(absolute[1]), Number(absolute[2]), Number(absolute[3])]]
      : partial
        ? [dueYear - 1, dueYear, dueYear + 1].map((year) => [
            year,
            Number(partial[1]),
            Number(partial[2]),
          ])
        : dayOnly
          ? [-1, 0, 1].map((offset) => {
              const month = new Date(
                Date.UTC(dueYear, dueMonth - 1 + offset, 1),
              );
              return [
                month.getUTCFullYear(),
                month.getUTCMonth() + 1,
                Number(dayOnly[1]),
              ];
            })
          : [];
    const valid = candidates.flatMap(([year, month, day]) => {
      const date = new Date(Date.UTC(year, month - 1, day));
      return date.getUTCMonth() + 1 === month && date.getUTCDate() === day
        ? [date]
        : [];
    });
    valid.sort(
      (a, b) =>
        Math.abs(a.getTime() - dueTime) - Math.abs(b.getTime() - dueTime),
    );
    if (valid[0]) dates.add(valid[0].toISOString().slice(0, 10));
  }
  return dates.size === 1 ? [...dates][0] : null;
}

export async function extractCardStatement(
  issuer: CardIssuer,
  bytes: Uint8Array,
  password: string,
): Promise<CardStatement> {
  const html = await unlock(bytes, password);
  const woori = issuer === "woori";
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) =>
    [...row[1].matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
      .map((cell) => visible(cell[2]))
      .filter(Boolean),
  );
  const start = rows.findIndex((row) =>
    row.some((cell) => /^이용\s*(일자|일)$/.test(cell)),
  );
  const details = rows
    .slice(start + 1)
    .filter((row) => /^\d{2}[./]\d{2}$/.test(row[0] ?? ""))
    .map((row) => ({
      usedOn: row[0].replace(".", "/"),
      merchant: row[woori ? 1 : 2],
      amount: won(row[woori ? 2 : 3]),
      charged: won(row.at(woori ? -1 : -3)),
    }));
  const text = visible(html);
  const heading = text.slice(0, 1500);
  const amount = won(
    woori
      ? heading.match(/결제금액\s*([\d,]+)\s*원/)?.[1]
      : rows.find((row) => row[0] === "총 결제금액")?.at(-1),
  );
  const parts = woori
    ? heading.match(/(20\d\d)년\s*(\d+)월\s*(\d+)일/)
    : heading.match(/(20\d\d)년\s*(\d+)/);
  const dateHeader = rows.findIndex((row) => row.includes("결제일"));
  const day = woori
    ? parts?.[3]
    : rows[dateHeader + 1]?.find((cell) => /^\d+일$/.test(cell))?.slice(0, -1);
  const dueOn =
    parts && day
      ? [parts[1], parts[2].padStart(2, "0"), day.padStart(2, "0")].join("-")
      : "";
  const date = new Date(dueOn);
  if (
    start < 0 ||
    !dueOn ||
    isNaN(+date) ||
    date.toISOString().slice(0, 10) !== dueOn ||
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    details.some(
      (row) =>
        !row.merchant ||
        !Number.isSafeInteger(row.amount) ||
        !Number.isSafeInteger(row.charged),
    )
  )
    throw new Error("결제일, 청구액 또는 이용 내역을 확인할 수 없습니다.");
  return {
    issuer,
    dueOn,
    withdrawalOn: statementWithdrawalDate(text, dueOn),
    amount,
    details,
    detailTotal: details.reduce((total, row) => total + row.charged, 0),
  };
}

export function extractGmailAttachments(raw: string) {
  const message = decoder.decode(decodeBase64(raw));
  const files: { issuer: CardIssuer; bytes: Uint8Array }[] = [];
  for (const header of message.matchAll(
    /^Content-Transfer-Encoding:[ \t]*base64[ \t]*\r?$/gim,
  )) {
    const start = header.index;
    const prefix = message.slice(0, start);
    const previousBoundary = [...prefix.matchAll(/^--[^\r\n]+/gm)].at(-1);
    const body = message
      .slice(start)
      .match(/\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)(?=\r?\n--)/);
    if (!previousBoundary || !body) continue;
    const headers = message.slice(previousBoundary.index, start + body.index!);
    const names = headers.replace(
      /=\?UTF-8\?B\?([^?]+)\?=/gi,
      (_, value: string) => decoder.decode(decodeBase64(value)),
    );
    const issuer = /\bWooriCard\.html\b/i.test(names)
      ? "woori"
      : /\bhyundaicard\.html\b/i.test(names)
        ? "hyundai"
        : undefined;
    if (issuer) files.push({ issuer, bytes: decodeBase64(body[1]) });
  }
  return files;
}
