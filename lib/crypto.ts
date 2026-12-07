import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { readFileSync } from "node:fs";

/** Read a master key file. Errors name the file, never its contents. */
export function readKey(file: string): Buffer {
  let key: string;
  try {
    key = readFileSync(file, "utf8").trim();
  } catch {
    throw new Error(`Can't read the key file ${file}. Set APP_KEY_FILE (see README).`);
  }
  if (key.length < 32) throw new Error(`The key file ${file} must hold at least 32 characters.`);
  return Buffer.from(key, "utf8");
}

let master: Buffer | undefined;
const kek = () => (master ??= readKey(process.env.APP_KEY_FILE || "/run/secrets/app_key"));

/**
 * A 32-byte subkey of the master key: `wrap` wraps workspace keys, `cookie`
 * signs cookies. Pass `from` to derive from another master (key rotation).
 */
export function keyFor(purpose: "wrap" | "cookie", from: Buffer = kek()): Buffer {
  return Buffer.from(hkdfSync("sha256", from, "", `posty:${purpose}`, 32));
}

const PREFIX = "v1.";

/**
 * AES-256-GCM: "v1." + base64(iv | tag | ciphertext). `aad` binds the value
 * to its row and field, so a ciphertext copied anywhere else won't open.
 */
export function seal(key: Buffer, plain: string, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export function open(key: Buffer, stored: string, aad: string): string {
  if (!stored.startsWith(PREFIX)) throw new Error("Not a v1 ciphertext");
  const raw = Buffer.from(stored.slice(PREFIX.length), "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

/** Sign a JSON payload with an expiry, for short-lived cookies (OAuth state). */
export function sign(payload: object, ttlSeconds: number): string {
  const body = Buffer.from(
    JSON.stringify({ ...payload, exp: Date.now() + ttlSeconds * 1000 }),
  ).toString("base64url");
  const mac = createHmac("sha256", keyFor("cookie")).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export function unsign<T>(token: string | undefined): T | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = createHmac("sha256", keyFor("cookie")).update(body).digest();
  const given = Buffer.from(mac, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const data = JSON.parse(Buffer.from(body, "base64url").toString()) as T & { exp: number };
  return data.exp > Date.now() ? data : null;
}

/** PKCE S256 challenge for a verifier. */
export const pkceChallenge = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

/**
 * True when an `Authorization: Bearer <token>` header carries `token`.
 * Fails closed when `token` is unset. Hashing first lets the constant-time
 * compare handle tokens of different lengths.
 */
export function bearerOk(header: string | null, token: string | undefined): boolean {
  const given = header?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token || !given) return false;
  return timingSafeEqual(
    createHash("sha256").update(given).digest(),
    createHash("sha256").update(token).digest(),
  );
}
