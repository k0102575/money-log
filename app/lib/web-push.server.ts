export type PushSettings = {
  PUSH_VAPID_JWK?: string;
  APP_ORIGIN?: string;
  AUTH_VERSION: string;
};

export type PushSubscriptionKeys = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type PushMessage =
  { kind: "test" | "withdrawal" } | { kind: "recurring"; month: string };

const encoder = new TextEncoder();
const curve = { name: "ECDH", namedCurve: "P-256" };
const signer = { name: "ECDSA", namedCurve: "P-256" };

export function isAppleEndpoint(value: string) {
  if (value.length > 2048) return false;
  const url = URL.parse(value);
  return (
    !!url &&
    url.href === value &&
    url.protocol === "https:" &&
    (url.hostname === "push.apple.com" ||
      url.hostname.endsWith(".push.apple.com")) &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.hash &&
    url.pathname !== "/"
  );
}

function decode(value: string) {
  return Uint8Array.from(
    atob(value.replace(/-/g, "+").replace(/_/g, "/")),
    (char) => char.charCodeAt(0),
  );
}

function encode(value: Uint8Array) {
  return btoa(String.fromCharCode(...value))
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function join(...parts: Uint8Array[]) {
  const bytes = new Uint8Array(
    parts.reduce((size, part) => size + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

export async function validPushKeys(p256dh: string, auth: string) {
  if (!/^[\w-]{87}$/.test(p256dh) || !/^[\w-]{22}$/.test(auth)) return false;
  try {
    await crypto.subtle.importKey("raw", decode(p256dh), curve, false, []);
    return true;
  } catch {
    return false;
  }
}

export function pushConfiguration(settings: PushSettings) {
  const subject = settings.APP_ORIGIN;
  if (!settings.PUSH_VAPID_JWK || !subject || !subject.startsWith("https://"))
    return;
  try {
    const jwk: JsonWebKey = JSON.parse(settings.PUSH_VAPID_JWK);
    if (
      jwk.kty !== "EC" ||
      jwk.crv !== "P-256" ||
      ![jwk.x, jwk.y, jwk.d].every(
        (value) => value && /^[\w-]{43}$/.test(value),
      )
    )
      return;
    const publicKey = encode(
      join(Uint8Array.of(4), decode(jwk.x!), decode(jwk.y!)),
    );
    return { jwk, subject, publicKey };
  } catch {
    return;
  }
}

type Configuration = NonNullable<ReturnType<typeof pushConfiguration>>;

async function derive(
  source: Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bits: number,
) {
  const key = await crypto.subtle.importKey("raw", source, "HKDF", false, [
    "deriveBits",
  ]);
  return crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    key,
    bits,
  );
}

export async function sendWebPush(
  configuration: Configuration,
  subscription: PushSubscriptionKeys,
  message: PushMessage,
  ttl: number,
  request = fetch,
) {
  if (!isAppleEndpoint(subscription.endpoint))
    throw new Error("Invalid Apple push endpoint");

  const recipient = decode(subscription.p256dh);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const [receiver, ephemeral, signingKey] = await Promise.all([
    crypto.subtle.importKey("raw", recipient, curve, false, []),
    crypto.subtle.generateKey(curve, true, ["deriveBits"]),
    crypto.subtle.importKey("jwk", configuration.jwk, signer, false, ["sign"]),
  ]);
  const [rawSender, shared] = await Promise.all([
    crypto.subtle.exportKey("raw", ephemeral.publicKey),
    crypto.subtle.deriveBits(
      { name: "ECDH", public: receiver },
      ephemeral.privateKey,
      256,
    ),
  ]);

  // RFC 8291 key derivation and single-record RFC 8188 framing.
  const sender = new Uint8Array(rawSender);
  const inputKey = new Uint8Array(
    await derive(
      new Uint8Array(shared),
      decode(subscription.auth),
      join(encoder.encode("WebPush: info\0"), recipient, sender),
      256,
    ),
  );
  const [key, iv] = await Promise.all([
    derive(
      inputKey,
      salt,
      encoder.encode("Content-Encoding: aes128gcm\0"),
      128,
    ),
    derive(inputKey, salt, encoder.encode("Content-Encoding: nonce\0"), 96),
  ]);
  const aesKey = await crypto.subtle.importKey("raw", key, "AES-GCM", false, [
    "encrypt",
  ]);
  const claims = {
    aud: new URL(subscription.endpoint).origin,
    sub: configuration.subject,
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const jwt = `${encode(encoder.encode('{"typ":"JWT","alg":"ES256"}'))}.${encode(encoder.encode(JSON.stringify(claims)))}`;
  const [record, signature] = await Promise.all([
    crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      aesKey,
      join(encoder.encode(JSON.stringify(message)), Uint8Array.of(2)),
    ),
    crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      signingKey,
      encoder.encode(jwt),
    ),
  ]);
  return request(subscription.endpoint, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: `vapid t=${jwt}.${encode(new Uint8Array(signature))}, k=${configuration.publicKey}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(ttl),
    },
    body: join(
      salt,
      Uint8Array.of(0, 0, 16, 0, sender.length),
      sender,
      new Uint8Array(record),
    ),
  });
}
