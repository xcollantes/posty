/**
 * The per-workspace vault against a real Postgres (compose.dev.yml). Skipped
 * when DATABASE_URL isn't reachable.
 */
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

process.env.DATABASE_URL ??= "postgres://posty:posty@localhost:5432/posty";

const { db, schema } = await import("@/lib/db");
const { readKey } = await import("@/lib/crypto");
const { toAccount } = await import("@/lib/accounts");
const { mastodon } = await import("@/lib/networks/mastodon");
const vault = await import("@/lib/vault");
const { appCreds, buildCredential, credentialStatus, decryptFor, encryptFor, getCredential, saveCredential, tokenAad } =
  vault;

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

const workspaces: string[] = [];
async function makeWorkspace() {
  const [row] = await db.insert(schema.workspaces).values({ name: `vault-test-${crypto.randomUUID()}` }).returning();
  workspaces.push(row.workspaceId);
  return row.workspaceId;
}

const events = (workspaceId: string) =>
  db.select().from(schema.credentialEvents).where(eq(schema.credentialEvents.workspaceId, workspaceId));

/** The pre-vault format, to test the one-time migration. */
function legacyEncrypt(appKey: string, plain: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(appKey).digest(), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

describe.runIf(reachable)("vault", () => {
  let a = "";
  let b = "";

  beforeAll(async () => {
    a = await makeWorkspace();
    b = await makeWorkspace();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await db.delete(schema.socialAccounts).where(inArray(schema.socialAccounts.workspaceId, workspaces));
    await db.delete(schema.workspaces).where(inArray(schema.workspaces.workspaceId, workspaces));
  });

  describe("workspace keys", () => {
    it("won't open one workspace's ciphertext in another", async () => {
      const sealed = await encryptFor(a, "token:x:1:access", "secret");
      expect(await decryptFor(a, "token:x:1:access", sealed)).toBe("secret");
      await expect(decryptFor(b, "token:x:1:access", sealed)).rejects.toThrow();
      await expect(decryptFor(a, "token:x:2:access", sealed)).rejects.toThrow();
    });

    it("creates exactly one key when first uses race", async () => {
      const ws = await makeWorkspace();
      const sealed = await Promise.all(Array.from({ length: 8 }, (_, i) => encryptFor(ws, "aad", `v${i}`)));
      const keys = await db.select().from(schema.workspaceKeys).where(eq(schema.workspaceKeys.workspaceId, ws));
      expect(keys).toHaveLength(1);
      expect(await Promise.all(sealed.map((s) => decryptFor(ws, "aad", s)))).toEqual(sealed.map((_, i) => `v${i}`));
    });

    it("goes with its workspace, taking its credentials and log", async () => {
      const ws = await makeWorkspace();
      await saveCredential(ws, "x", { clientId: "id", clientSecret: "s" }, null);
      await db.delete(schema.workspaces).where(eq(schema.workspaces.workspaceId, ws));
      for (const table of [schema.workspaceKeys, schema.workspaceCredentials, schema.credentialEvents]) {
        expect(await db.select().from(table).where(eq(table.workspaceId, ws))).toEqual([]);
      }
    });
  });

  describe("credentials", () => {
    it("keeps a stored value when its field is left blank", async () => {
      const first = buildCredential("x", { clientId: "id1", clientSecret: "secret1" }, null);
      expect(first).toEqual({ data: { clientId: "id1", clientSecret: "secret1" } });
      if (!("data" in first)) throw new Error("not built");
      await saveCredential(a, "x", first.data, null);
      expect(buildCredential("x", { clientId: "id2", clientSecret: "  " }, await getCredential(a, "x"))).toEqual({
        data: { clientId: "id2", clientSecret: "secret1" },
      });
      expect(buildCredential("x", { clientId: "id2" }, null)).toEqual({ error: "OAuth 2.0 Client Secret is required" });
      expect(buildCredential("pinterest", { clientId: "p", clientSecret: "s", sandbox: "" }, { sandbox: true })).toEqual({
        data: { clientId: "p", clientSecret: "s", sandbox: true },
      });
    });

    it("logs every change, and the status never carries the data", async () => {
      const ws = await makeWorkspace();
      await saveCredential(ws, "linkedin", { clientId: "id", clientSecret: "s" }, null);
      await saveCredential(ws, "linkedin", { clientId: "id", clientSecret: "s2" }, null);
      await vault.deleteCredential(ws, "linkedin", null);
      await saveCredential(ws, "youtube", { clientId: "id", clientSecret: "status-secret" }, null);
      expect((await events(ws)).map((e) => `${e.provider} ${e.action}`).sort()).toEqual([
        "linkedin delete",
        "linkedin set",
        "linkedin set",
        "youtube set",
      ]);
      const status = await credentialStatus(ws);
      expect(status.map((s) => Object.keys(s).sort())).toEqual([["provider", "updatedAt", "updatedBy"]]);
      expect(JSON.stringify(status)).not.toMatch(/status-secret|v1\./);
    });

    it("reports missing app credentials without asking to reconnect", async () => {
      await expect(appCreds(b, "tiktok")).rejects.toMatchObject({
        message: expect.stringMatching(/TikTok isn't set up in this workspace/),
        reconnect: false,
      });
    });
  });

  describe("mastodon", () => {
    it("registers once per workspace, and again when the redirect URI changes", async () => {
      let registered = 0;
      vi.stubGlobal("fetch", async (url: string) => {
        if (!url.endsWith("/api/v1/apps")) throw new Error(`unexpected fetch ${url}`);
        registered++;
        return Response.json({ client_id: `client-${registered}`, client_secret: "s" });
      });
      const connect = mastodon.connect as import("@/lib/networks/types").OAuthConnect;
      const start = (workspaceId: string, redirectUri = "https://posty.test/api/connect/mastodon/callback") =>
        connect.authorize({ workspaceId, state: "s", codeVerifier: "v", redirectUri, data: {} }, { instance: "toot.example" });
      const clientId = async (p: Promise<{ url: string }>) => new URL((await p).url).searchParams.get("client_id");

      const ws1 = await makeWorkspace();
      const ws2 = await makeWorkspace();
      expect(await clientId(start(ws1))).toBe("client-1");
      expect(await clientId(start(ws2))).toBe("client-2");
      expect(await clientId(start(ws1))).toBe("client-1");
      expect(await clientId(start(ws1, "https://renamed.test/api/connect/mastodon/callback"))).toBe("client-3");
      expect((await events(ws1)).map((e) => `${e.provider} ${e.action}`)).toEqual([
        "mastodon:https://toot.example register",
        "mastodon:https://toot.example register",
      ]);
    });
  });

  describe("migrating tokens from APP_KEY", () => {
    it("converts every legacy secret, rolls back on a wrong or missing key, and runs once", async () => {
      const ws = await makeWorkspace();
      const did = `did:plc:vault-test-${crypto.randomUUID()}`;
      const [row] = await db
        .insert(schema.socialAccounts)
        .values({
          workspaceId: ws,
          network: "bluesky",
          providerAccountId: did,
          name: "legacy",
          accessTokenEnc: legacyEncrypt("old-app-key", "old-access"),
          refreshTokenEnc: legacyEncrypt("old-app-key", "old-refresh"),
          meta: { handle: "legacy.test", appPasswordEnc: legacyEncrypt("old-app-key", "old-password") },
        })
        .returning();
      const stored = async () =>
        (await db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.socialAccountId, row.socialAccountId)))[0];

      await expect(vault.migrateLegacySecrets(undefined)).rejects.toThrow(/APP_KEY/);
      await expect(vault.migrateLegacySecrets("wrong-key")).rejects.toThrow();
      expect((await stored()).accessTokenEnc).toBe(row.accessTokenEnc);

      expect(await vault.migrateLegacySecrets("old-app-key")).toBeGreaterThanOrEqual(1);
      const after = await stored();
      expect(await toAccount(after)).toMatchObject({ accessToken: "old-access", refreshToken: "old-refresh" });
      const password = String(after.meta.appPasswordEnc);
      expect(await decryptFor(ws, tokenAad("bluesky", did, "app-password"), password)).toBe("old-password");
      expect(after.meta.handle).toBe("legacy.test");

      expect(await vault.migrateLegacySecrets(undefined)).toBe(0);
      expect(await stored()).toEqual(after);
    });
  });

  describe("importing .env app keys", () => {
    const flag = eq(schema.appSettings.key, "vault:env-imported");

    afterAll(() => db.delete(schema.appSettings).where(flag));

    it("copies them only into workspaces with accounts on that network, once", async () => {
      await db.delete(schema.appSettings).where(flag);
      const withX = await makeWorkspace();
      const withoutX = await makeWorkspace();
      await db.insert(schema.socialAccounts).values({
        workspaceId: withX,
        network: "x",
        providerAccountId: `vault-test-${crypto.randomUUID()}`,
        name: "x account",
        accessTokenEnc: await encryptFor(withX, "unused", "t"),
      });
      vi.stubEnv("X_CLIENT_ID", "env-x-id");
      vi.stubEnv("X_CLIENT_SECRET", "env-x-secret");

      expect(await vault.importEnvCredentials()).toContainEqual(expect.stringMatching(/^x → vault-test-/));
      expect(await getCredential(withX, "x")).toEqual({ clientId: "env-x-id", clientSecret: "env-x-secret" });
      expect(await getCredential(withoutX, "x")).toBeNull();
      expect((await events(withX)).map((e) => e.action)).toEqual(["import"]);

      vi.stubEnv("X_CLIENT_ID", "changed");
      expect(await vault.importEnvCredentials()).toEqual([]);
      expect(await getCredential(withX, "x")).toMatchObject({ clientId: "env-x-id" });
    });
  });

  describe("rotating the master key", () => {
    it("re-wraps every key, skips done ones, and refuses keys that open nothing", async () => {
      const current = readKey(process.env.APP_KEY_FILE!);
      const next = randomBytes(32).toString("base64");
      const nextKey = Buffer.from(next);
      const sealed = await encryptFor(a, "aad", "kept");
      const total = (await db.select().from(schema.workspaceKeys)).length;

      await expect(vault.rewrapAll(Buffer.from("x".repeat(40)), Buffer.from("y".repeat(40)))).rejects.toThrow(/Neither key/);
      expect(await vault.rewrapAll(current, nextKey)).toBe(total);
      try {
        // This process still runs on the old key, so nothing opens now.
        await expect(decryptFor(a, "aad", sealed)).rejects.toThrow();
        expect(await vault.rewrapAll(current, nextKey)).toBe(0);
      } finally {
        expect(await vault.rewrapAll(nextKey, current)).toBe(total);
      }
      expect(await decryptFor(a, "aad", sealed)).toBe("kept");
      await vault.checkKek();
    });
  });
});
