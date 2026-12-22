import { and, count, eq, inArray, ne, sql } from "drizzle-orm";
import sharp from "sharp";
import { db, schema } from "@/lib/db";
import { getNetwork } from "@/lib/networks";
import { NetworkError } from "@/lib/networks/http";
import type { Account, ConnectedAccount, TokenSet } from "@/lib/networks/types";
import { decryptFor, encryptFor, tokenAad } from "@/lib/vault";

type Row = typeof schema.socialAccounts.$inferSelect;

/** Seal a token with its workspace's key, bound to this account and field. */
const sealToken = (workspaceId: string, network: string, providerAccountId: string, field: "access" | "refresh", token: string) =>
  encryptFor(workspaceId, tokenAad(network, providerAccountId, field), token);

export async function toAccount(row: Row): Promise<Account> {
  if (!row.accessTokenEnc) {
    throw new NetworkError("This account moved workspace; reconnect it", null, false, true);
  }
  const open = (field: "access" | "refresh", stored: string) =>
    decryptFor(row.workspaceId, tokenAad(row.network, row.providerAccountId, field), stored);
  return {
    socialAccountId: row.socialAccountId,
    workspaceId: row.workspaceId,
    providerAccountId: row.providerAccountId,
    name: row.name,
    username: row.username,
    accessToken: await open("access", row.accessTokenEnc),
    refreshToken: row.refreshTokenEnc ? await open("refresh", row.refreshTokenEnc) : null,
    expiresAt: row.expiresAt,
    tokenIssuedAt: row.tokenIssuedAt,
    meta: row.meta,
  };
}

/** Download a remote avatar into a small data: URI (remote CDN URLs expire). */
async function avatarDataUri(url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const webp = await sharp(Buffer.from(await res.arrayBuffer())).resize(96, 96).webp({ quality: 80 }).toBuffer();
    return `data:image/webp;base64,${webp.toString("base64")}`;
  } catch {
    return null;
  }
}

/**
 * Insert or update accounts returned by a connect flow. `refreshed` counts
 * accounts that were already connected, i.e. the provider reused the
 * browser's sign-in instead of letting the user pick another account.
 * `elsewhere` counts accounts left untouched because they're in another
 * workspace: Facebook and YouTube return everything the login manages, so a
 * reconnect must not pull in, or unpause, another company's accounts.
 */
export async function saveConnected(network: string, accounts: ConnectedAccount[], workspaceId: string) {
  const ids = accounts.map((a) => a.providerAccountId);
  const existing = ids.length
    ? await db
        .select({ id: schema.socialAccounts.providerAccountId, workspaceId: schema.socialAccounts.workspaceId })
        .from(schema.socialAccounts)
        .where(and(eq(schema.socialAccounts.network, network), inArray(schema.socialAccounts.providerAccountId, ids)))
    : [];
  const elsewhere = new Set(existing.filter((e) => e.workspaceId !== workspaceId).map((e) => e.id));
  for (const a of accounts) {
    if (elsewhere.has(a.providerAccountId)) continue;
    const values = {
      network,
      providerAccountId: a.providerAccountId,
      name: a.name,
      username: a.username ?? null,
      avatar: await avatarDataUri(a.avatarUrl),
      accessTokenEnc: await sealToken(workspaceId, network, a.providerAccountId, "access", a.accessToken),
      refreshTokenEnc: a.refreshToken
        ? await sealToken(workspaceId, network, a.providerAccountId, "refresh", a.refreshToken)
        : null,
      expiresAt: a.expiresAt ?? null,
      tokenIssuedAt: new Date(),
      meta: a.meta ?? {},
      isActive: true,
      needsReconnect: false,
    };
    await db
      .insert(schema.socialAccounts)
      .values({ ...values, workspaceId })
      .onConflictDoUpdate({
        target: [schema.socialAccounts.network, schema.socialAccounts.providerAccountId],
        set: {
          ...values,
          // Reason: DeviantArt's saved session is uploaded apart from the
          // connect flow, so a reconnect must not drop it.
          meta: sql`excluded.meta || jsonb_strip_nulls(jsonb_build_object(
            'webSessionEnc', ${schema.socialAccounts.meta}->'webSessionEnc',
            'webSessionSavedAt', ${schema.socialAccounts.meta}->'webSessionSavedAt'))`,
        },
        // Reason: if it moved since the check above, these tokens are sealed
        // with the wrong workspace's key. Leave that row alone.
        setWhere: eq(schema.socialAccounts.workspaceId, workspaceId),
      });
  }
  return {
    added: accounts.length - existing.length,
    refreshed: existing.length - elsewhere.size,
    elsewhere: elsewhere.size,
  };
}

/**
 * Move an account to another workspace. Refused while unpublished posts use it,
 * since a post can't target another workspace's account. Published and failed
 * posts stay where they were written. Its tokens, app password and web session are sealed
 * with the old workspace's key and app, so they're deleted: reconnect it there.
 */
export async function moveAccountTo(socialAccountId: string, workspaceId: string): Promise<{ error?: string }> {
  return db.transaction(async (tx) => {
    // Reason: the same lock as withFreshToken, so a refresh can't write
    // tokens back after they're cleared.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${socialAccountId}))`);
    const [{ n }] = await tx
      .select({ n: count() })
      .from(schema.postTargets)
      .where(
        and(
          eq(schema.postTargets.socialAccountId, socialAccountId),
          inArray(schema.postTargets.status, ["pending", "publishing"]),
        ),
      );
    if (n) {
      return { error: `${n} draft or scheduled post${n === 1 ? " still uses" : "s still use"} this account. Publish, edit or delete them first.` };
    }
    await tx
      .update(schema.socialAccounts)
      .set({
        workspaceId,
        accessTokenEnc: null,
        refreshTokenEnc: null,
        expiresAt: null,
        needsReconnect: true,
        meta: sql`${schema.socialAccounts.meta} - '{appPasswordEnc,webSessionEnc,webSessionSavedAt}'::text[]`,
      })
      .where(and(eq(schema.socialAccounts.socialAccountId, socialAccountId), ne(schema.socialAccounts.workspaceId, workspaceId)));
    return {};
  });
}

/**
 * Change only these keys of an account's meta. Reason: writing back a copy read
 * earlier could restore a web session that was removed in the meantime.
 */
export const mergeMeta = (meta: Record<string, unknown>) =>
  // ::text first, or postgres.js would encode the JSON a second time.
  sql`${schema.socialAccounts.meta} || ${JSON.stringify(meta)}::text::jsonb`;

async function applyTokens(tx: Pick<typeof db, "update">, row: Row, t: TokenSet) {
  const seal = (field: "access" | "refresh", token: string) =>
    sealToken(row.workspaceId, row.network, row.providerAccountId, field, token);
  await tx
    .update(schema.socialAccounts)
    .set({
      accessTokenEnc: await seal("access", t.accessToken),
      ...(t.refreshToken !== undefined
        ? { refreshTokenEnc: t.refreshToken ? await seal("refresh", t.refreshToken) : null }
        : {}),
      expiresAt: t.expiresAt ?? null,
      tokenIssuedAt: new Date(),
      ...(t.meta ? { meta: mergeMeta(t.meta) } : {}),
      needsReconnect: false,
    })
    .where(eq(schema.socialAccounts.socialAccountId, row.socialAccountId));
}

export async function markReconnect(socialAccountId: string) {
  await db
    .update(schema.socialAccounts)
    .set({ needsReconnect: true })
    .where(eq(schema.socialAccounts.socialAccountId, socialAccountId));
}

const REFRESH_MARGIN_MS = 5 * 60_000;

/**
 * Load an account with a usable access token. Refreshes under a per-account
 * advisory lock and saves rotated refresh tokens in the same transaction, so
 * two workers can never burn the same single-use refresh token.
 */
export async function withFreshToken(socialAccountId: string, force = false): Promise<Account> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${socialAccountId}))`);
      const [row] = await tx
        .select()
        .from(schema.socialAccounts)
        .where(eq(schema.socialAccounts.socialAccountId, socialAccountId));
      if (!row) throw new NetworkError("Account no longer exists");
      const network = getNetwork(row.network);
      const acct = await toAccount(row);
      const expiring = acct.expiresAt && acct.expiresAt.getTime() - Date.now() < REFRESH_MARGIN_MS;
      if (!network.refresh || !(force || expiring)) {
        if (acct.expiresAt && acct.expiresAt.getTime() < Date.now()) {
          throw new NetworkError(`${network.info.label} token expired; reconnect the account`, null, false, true);
        }
        return acct;
      }
      const tokens = await network.refresh(acct);
      await applyTokens(tx, row, tokens);
      return {
        ...acct,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken === undefined ? acct.refreshToken : tokens.refreshToken,
        expiresAt: tokens.expiresAt ?? null,
        tokenIssuedAt: new Date(),
        meta: { ...acct.meta, ...(tokens.meta ?? {}) },
      };
    });
  } catch (err) {
    if (err instanceof NetworkError && err.reconnect) await markReconnect(socialAccountId);
    throw err;
  }
}
