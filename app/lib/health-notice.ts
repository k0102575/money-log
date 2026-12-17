import { extractText } from "unpdf";
import { decodeBase64 } from "./card-statement.ts";

export type HealthNotice = {
  billingMonth: string;
  dueOn: string;
  amount: number;
};

export function scheduledHealthWithdrawal(
  notice: HealthNotice,
  preferredDay?: string,
) {
  if (preferredDay !== "10" || notice.amount <= 0) return null;

  const [year, month] = notice.billingMonth.split("-").map(Number);
  const regularDate = new Date(Date.UTC(year, month, 10))
    .toISOString()
    .slice(0, 10);
  // Regular collection follows the adjusted due date on the next month's notice.
  if (
    notice.dueOn.slice(0, 7) !== regularDate.slice(0, 7) ||
    notice.dueOn < regularDate
  )
    return null;

  const date = new Date(notice.dueOn);
  const weekday = date.getUTCDay();
  if (weekday === 6) date.setUTCDate(date.getUTCDate() + 2);
  if (weekday === 0) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export function healthNoticeLink(raw: string) {
  const message = new TextDecoder().decode(decodeBase64(raw));
  const head = message.split(/\r?\n\r?\n/, 1)[0].replace(/\r?\n[ \t]+/g, " ");
  const sender = head.match(/^From:\s*(.+)$/im)?.[1].trim();
  if (!sender || !/(?:^|<)webmaster@nhis\.or\.kr>?$/i.test(sender)) return;
  const encoded = message.match(
    /(?:^|\r?\n)Content-Transfer-Encoding:[ \t]*base64[ \t]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n([A-Za-z0-9+/=\r\n]+)(?=\r?\n--|$)/i,
  )?.[1];
  if (!encoded) return;
  const html = new TextDecoder().decode(decodeBase64(encoded));
  const links = new Set(
    Array.from(
      html.matchAll(
        /\bhref\s*=\s*["'](https:\/\/violet\.nhis\.or\.kr\/common\/pdf_down\.do\?[A-Za-z0-9+/_=%-]{20,600})["']/gi,
      ),
      ([, url]) => url,
    ),
  );
  return links.size === 1 ? [...links][0] : undefined;
}

export function parseHealthNotice(text: string): HealthNotice {
  const body = text.normalize("NFKC").replace(/\s+/g, " ");
  const month = body.match(
    /(20\d{2})년\s*(\d{1,2})월\s*건강\s*\/\s*장기요양보험료\s*고지서/,
  );
  const due = body.match(
    /납부\s*기한\s*(20\d{2})년\s*(\d{1,2})월\s*(\d{1,2})일/,
  );
  const amountText = body.match(
    /납부\s*할\s*보험료\s*\([^)]*\)\s*(\d[\d,]*)\s*원/,
  )?.[1];
  const amount = amountText ? Number(amountText.replace(/,/g, "")) : NaN;
  if (
    !month ||
    +month[2] < 1 ||
    +month[2] > 12 ||
    !due ||
    !Number.isSafeInteger(amount) ||
    amount < 0
  )
    throw new Error(
      "건강보험 고지월, 납부기한 또는 납부할 보험료를 읽을 수 없습니다.",
    );
  const dueOn = `${due[1]}-${due[2].padStart(2, "0")}-${due[3].padStart(2, "0")}`;
  const timestamp = Date.parse(dueOn);
  if (
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== dueOn
  )
    throw new Error("고지서의 납부기한이 올바르지 않습니다.");
  return {
    billingMonth: `${month[1]}-${month[2].padStart(2, "0")}`,
    dueOn,
    amount,
  };
}

export async function extractHealthNotice(pdf: Uint8Array, password: string) {
  const { text } = await extractText(
    { data: pdf, password, useSystemFonts: false },
    {
      pages: [1],
      mergePages: true,
    },
  );
  return parseHealthNotice(text);
}
