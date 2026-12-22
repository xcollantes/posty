/**
 * Per-workspace envelope encryption. The only module that touches workspace
 * data keys (DEKs): each workspace has a random 32-byte key, wrapped by the
 * master key's `wrap` subkey, and every token and app credential is sealed
 * with its workspace's key and an AAD naming its row and field.
 *
 * ponytail: no DEK cache, one DB read per encrypt or decrypt. Add a Map if
 * profiling ever shows it.
 */
import { createDecipheriv, createHash, randomBytes } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { keyFor, open, seal } from "@/lib/crypto";
import { db, schema } from "@/lib/db";
import {
  type AppNetwork,
  CREDENTIALS,
  type CredentialField,
  type CredentialProvider,
  NETWORKS,
} from "@/lib/networks/catalog";
import { NetworkError } from "@/lib/networks/http";
import { getSetting, setSetting } from "@/lib/settings";

type Q = Pick<typeof db, "select" | "insert" | "update" | "delete" | "execute">;

const dekAad = (workspaceId: string) => `dek:${workspaceId}`;

async function dekFor(workspaceId: string, q: Q = db): Promise<Buffer> {
  const find = () =>
    q.select().from(schema.workspaceKeys).where(eq(schema.workspaceKeys.workspaceId, workspaceId));
  let [row] = await find();
  if (!row) {
    // Reason: two first uses can race; the loser's insert does nothing and
    // both read the winner's key.
    const fresh = seal(keyFor("wrap"), randomBytes(32).toString("base64"), dekAad(workspaceId));
    await q.insert(schema.workspaceKeys).values({ workspaceId, wrappedDek: fresh }).onConflictDoNothing();
    [row] = await find();
  }
  return Buffer.from(open(keyFor("wrap"), row.wrappedDek, dekAad(workspaceId)), "base64");
}

export async function encryptFor(workspaceId: string, aad: string, plain: string, q: Q = db) {
  return seal(await dekFor(workspaceId, q), plain, aad);
}

export async function decryptFor(workspaceId: string, aad: string, stored: string, q: Q = db) {
  return open(await dekFor(workspaceId, q), stored, aad);
}

export const tokenAad = (
  network: string,
  providerAccountId: string,
  field: "access" | "refresh" | "app-password" | "web-session",
) =>
  `token:${network}:${providerAccountId}:${field}`;

const credAad = (provider: string) => `cred:${provider}`;
const credentialRow = (workspaceId: string, provider: string) =>
  and(eq(schema.workspaceCredentials.workspaceId, workspaceId), eq(schema.workspaceCredentials.provider, provider));

/** A provider is a CREDENTIALS key or `mastodon:<origin>`. */
export async function getCredential<T = Record<string, unknown>>(workspaceId: string, provider: string): Promise<T | null> {
  const [row] = await db
    .select({ dataEnc: schema.workspaceCredentials.dataEnc })
    .from(schema.workspaceCredentials)
    .where(credentialRow(workspaceId, provider));
  return row ? (JSON.parse(await decryptFor(workspaceId, credAad(provider), row.dataEnc)) as T) : null;
}

export type AppCreds = { clientId: string; clientSecret: string; configId?: string; sandbox?: boolean };

/** A network's app credentials in this workspace. Missing ones aren't a reconnect. */
export async function appCreds(workspaceId: string, network: AppNetwork): Promise<AppCreds> {
  const creds = await getCredential<AppCreds>(workspaceId, network);
  if (!creds) {
    throw new NetworkError(
      `${NETWORKS[network].label} isn't set up in this workspace. Add its app credentials on the Accounts page.`,
    );
  }
  return creds;
}

type Action = "set" | "import" | "register";

export async function saveCredential(
  workspaceId: string,
  provider: string,
  data: Record<string, unknown>,
  userId: string | null,
  action: Action = "set",
) {
  const dataEnc = await encryptFor(workspaceId, credAad(provider), JSON.stringify(data));
  const values = { dataEnc, updatedAt: new Date(), updatedBy: userId };
  await db.transaction(async (tx) => {
    await tx
      .insert(schema.workspaceCredentials)
      .values({ workspaceId, provider, ...values })
      .onConflictDoUpdate({
        target: [schema.workspaceCredentials.workspaceId, schema.workspaceCredentials.provider],
        set: values,
      });
    await tx.insert(schema.credentialEvents).values({ workspaceId, provider, action, userId });
  });
}

export async function deleteCredential(workspaceId: string, provider: string, userId: string | null) {
  await db.transaction(async (tx) => {
    const gone = await tx
      .delete(schema.workspaceCredentials)
      .where(credentialRow(workspaceId, provider))
      .returning({ provider: schema.workspaceCredentials.provider });
    if (gone.length) await tx.insert(schema.credentialEvents).values({ workspaceId, provider, action: "delete", userId });
  });
}

/** Which credentials are set, when and by whom. Never reads the data. */
export function credentialStatus(workspaceId: string) {
  return db
    .select({
      provider: schema.workspaceCredentials.provider,
      updatedAt: schema.workspaceCredentials.updatedAt,
      updatedBy: schema.users.name,
    })
    .from(schema.workspaceCredentials)
    .leftJoin(schema.users, eq(schema.users.userId, schema.workspaceCredentials.updatedBy))
    .where(eq(schema.workspaceCredentials.workspaceId, workspaceId))
    .orderBy(desc(schema.workspaceCredentials.updatedAt));
}

const MAX_FIELD = 500;
const MAX_KEY_FILE = 20_000;
const BUCKET_RE = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;

/**
 * Turn a credential form into the data to store. A blank field keeps the
 * stored value, since the form never shows it.
 */
export function buildCredential(
  provider: CredentialProvider,
  values: Record<string, unknown>,
  existing: Record<string, unknown> | null,
): { data: Record<string, unknown> } | { error: string } {
  const data: Record<string, unknown> = {};
  const fields: CredentialField[] = CREDENTIALS[provider];
  for (const f of fields) {
    const value = String(values?.[f.name] ?? "").trim();
    if (f.type === "boolean") {
      data[f.name] = value ? value === "true" : Boolean(existing?.[f.name]);
      continue;
    }
    if (value.length > (f.type === "textarea" ? MAX_KEY_FILE : MAX_FIELD)) return { error: `${f.label} is too long` };
    if (f.name === "serviceAccountKey") {
      if (!value && existing) {
        Object.assign(data, { clientEmail: existing.clientEmail, privateKey: existing.privateKey });
        continue;
      }
      const key = serviceAccount(value);
      if (!key) return { error: "Paste the service account's JSON key file (type service_account)." };
      Object.assign(data, key);
      continue;
    }
    data[f.name] = value || existing?.[f.name];
    if (!data[f.name]) return { error: `${f.label} is required` };
    if (f.name === "bucket" && !BUCKET_RE.test(String(data.bucket))) return { error: "That isn't a valid bucket name" };
  }
  return { data };
}

/** Only the email and private key of a service account key file. */
function serviceAccount(json: string): { clientEmail: string; privateKey: string } | null {
  let key: Record<string, unknown>;
  try {
    key = JSON.parse(json);
  } catch {
    // Reason: never echo the input, it's a private key.
    return null;
  }
  const { type, client_email: clientEmail, private_key: privateKey } = key ?? {};
  // Reason: other types (external_account...) make the library fetch tokens
  // from URLs in the file.
  if (type !== "service_account" || typeof clientEmail !== "string" || typeof privateKey !== "string") return null;
  if (!privateKey.includes("PRIVATE KEY")) return null;
  return { clientEmail, privateKey };
}

// ---- One-time helpers (scripts/migrate.ts, scripts/rotate-key.ts) ----

/** Unwrap one workspace key, so a wrong APP_KEY_FILE stops the start. */
export async function checkKek() {
  const [row] = await db.select().from(schema.workspaceKeys).limit(1);
  if (!row) return;
  try {
    open(keyFor("wrap"), row.wrappedDek, dekAad(row.workspaceId));
  } catch {
    throw new Error("APP_KEY_FILE isn't this database's key. Restore the right key file (see README).");
  }
}

/** The pre-vault format: base64(iv | tag | ct) under sha256(APP_KEY), no AAD. */
function legacyDecrypt(key: Buffer, stored: string): string {
  const raw = Buffer.from(stored, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12), { authTagLength: 16 });
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

/**
 * Re-encrypt tokens and Bluesky app passwords still under the old APP_KEY
 * with their workspace key. All or nothing: a wrong key rolls everything back.
 * Returns how many accounts it converted.
 */
export async function migrateLegacySecrets(appKey = process.env.APP_KEY): Promise<number> {
  const a = schema.socialAccounts;
  return db.transaction(async (tx) => {
    const legacy = await tx
      .select({ id: a.socialAccountId })
      .from(a)
      .where(
        sql`${a.accessTokenEnc} not like 'v1.%' or ${a.refreshTokenEnc} not like 'v1.%'
          or ${a.meta}->>'appPasswordEnc' not like 'v1.%'`,
      );
    if (!legacy.length) return 0;
    if (!appKey) {
      throw new Error(`${legacy.length} account(s) still use the old APP_KEY. Keep APP_KEY in .env for this one start.`);
    }
    const key = createHash("sha256").update(appKey).digest();
    for (const { id } of legacy) {
      // Reason: the same lock as withFreshToken, so a running worker can't
      // refresh the row between the read and the write.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${id}))`);
      const [row] = await tx.select().from(a).where(eq(a.socialAccountId, id));
      const convert = async (stored: string | null, field: "access" | "refresh" | "app-password") =>
        stored && !stored.startsWith("v1.")
          ? encryptFor(row.workspaceId, tokenAad(row.network, row.providerAccountId, field), legacyDecrypt(key, stored), tx)
          : stored;
      const password = row.meta.appPasswordEnc;
      await tx
        .update(a)
        .set({
          accessTokenEnc: await convert(row.accessTokenEnc, "access"),
          refreshTokenEnc: await convert(row.refreshTokenEnc, "refresh"),
          ...(typeof password === "string"
            ? { meta: { ...row.meta, appPasswordEnc: await convert(password, "app-password") } }
            : {}),
        })
        .where(eq(a.socialAccountId, id));
    }
    return legacy.length;
  });
}

const IMPORTED = "vault:env-imported";

/**
 * Once: copy each network's .env app keys into every workspace that has
 * accounts on it, so refresh tokens (X and TikTok rotate them) keep working.
 * Returns what was imported, e.g. ["x → Acme"].
 */
export async function importEnvCredentials(): Promise<string[]> {
  if (await getSetting(IMPORTED)) return [];
  const env = process.env;
  const done: string[] = [];
  for (const network of Object.keys(CREDENTIALS) as CredentialProvider[]) {
    if (network === "gcs") continue;
    const p = network.toUpperCase();
    const [clientId, clientSecret] = [env[`${p}_CLIENT_ID`], env[`${p}_CLIENT_SECRET`]];
    if (!clientId || !clientSecret) continue;
    const data: AppCreds = { clientId, clientSecret };
    if (network === "instagram" && env.INSTAGRAM_CONFIG_ID) data.configId = env.INSTAGRAM_CONFIG_ID;
    if (network === "pinterest") data.sandbox = (env.PINTEREST_API_BASE ?? "").includes("api-sandbox.");
    const inUse = await db
      .selectDistinct({ workspaceId: schema.socialAccounts.workspaceId, name: schema.workspaces.name })
      .from(schema.socialAccounts)
      .innerJoin(schema.workspaces, eq(schema.workspaces.workspaceId, schema.socialAccounts.workspaceId))
      .where(eq(schema.socialAccounts.network, network));
    for (const w of inUse) {
      await saveCredential(w.workspaceId, network, data, null, "import");
      done.push(`${network} → ${w.name}`);
    }
  }
  await setSetting(IMPORTED, true);
  return done;
}

/**
 * Re-wrap every workspace key from one master key to another, in one
 * transaction. Rows already under the new key are skipped, so a rerun is safe.
 */
export async function rewrapAll(oldMaster: Buffer, newMaster: Buffer): Promise<number> {
  const [oldWrap, newWrap] = [keyFor("wrap", oldMaster), keyFor("wrap", newMaster)];
  return db.transaction(async (tx) => {
    let n = 0;
    for (const row of await tx.select().from(schema.workspaceKeys)) {
      const aad = dekAad(row.workspaceId);
      const tryOpen = (k: Buffer) => {
        try {
          return open(k, row.wrappedDek, aad);
        } catch {
          return null;
        }
      };
      if (tryOpen(newWrap) !== null) continue;
      const dek = tryOpen(oldWrap);
      if (dek === null) throw new Error(`Neither key opens workspace ${row.workspaceId}'s key. Nothing was changed.`);
      await tx
        .update(schema.workspaceKeys)
        .set({ wrappedDek: seal(newWrap, dek, aad) })
        .where(eq(schema.workspaceKeys.workspaceId, row.workspaceId));
      n++;
    }
    return n;
  });
}
