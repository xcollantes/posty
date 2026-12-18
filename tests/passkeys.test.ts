/**
 * One-time sign-in links against a real Postgres (compose.dev.yml). Skipped
 * when DATABASE_URL isn't reachable.
 */
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

process.env.DATABASE_URL ??= "postgres://posty:posty@localhost:5432/posty";
process.env.APP_URL = "https://posty.example.ts.net";

let sessionToken: string | undefined;
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => (sessionToken ? { value: sessionToken } : undefined),
    set: (_name: string, value: string) => {
      sessionToken = value;
    },
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { db, schema } = await import("@/lib/db");
const { consumeSignInLink, findSignInLink, issueSignInLink, rp } = await import("@/lib/passkeys");
const { randomToken, sha256 } = await import("@/lib/crypto");

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tokenOf = (url: string) => url.split("/login/link/")[1];

describe("relying party", () => {
  it("binds passkeys to APP_URL's hostname and origin", () => {
    expect(rp()).toMatchObject({ rpID: "posty.example.ts.net", origin: "https://posty.example.ts.net" });
  });
});

describe.runIf(reachable)("sign-in links", () => {
  let userId = "";

  beforeAll(async () => {
    [{ userId }] = await db
      .insert(schema.users)
      .values({ email: `passkeys-test-${crypto.randomUUID()}@example.test`, name: "Test", role: "owner" })
      .returning();
  });

  afterAll(async () => {
    await db.delete(schema.users).where(eq(schema.users.userId, userId));
  });

  it("can be read any number of times but used only once", async () => {
    const token = tokenOf(await issueSignInLink(userId));
    expect((await findSignInLink(token))?.userId).toBe(userId);
    expect((await findSignInLink(token))?.userId).toBe(userId);
    expect(await consumeSignInLink(token)).toBe(userId);
    expect(await consumeSignInLink(token)).toBeNull();
    expect(await findSignInLink(token)).toBeNull();
  });

  it("dies when a newer link is issued", async () => {
    const old = tokenOf(await issueSignInLink(userId));
    const fresh = tokenOf(await issueSignInLink(userId));
    expect(await consumeSignInLink(old)).toBeNull();
    expect(await consumeSignInLink(fresh)).toBe(userId);
  });

  it("dies when it expires", async () => {
    const token = tokenOf(await issueSignInLink(userId));
    await db
      .update(schema.signInLinks)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.signInLinks.userId, userId));
    expect(await findSignInLink(token)).toBeNull();
    expect(await consumeSignInLink(token)).toBeNull();
  });

  it("rejects made-up tokens", async () => {
    expect(await consumeSignInLink("not-a-real-token")).toBeNull();
  });
});

describe.runIf(reachable)("issuing links in Settings", () => {
  const ids: string[] = [];
  const makeUser = async () => {
    const [{ userId }] = await db
      .insert(schema.users)
      .values({ email: `passkeys-test-${crypto.randomUUID()}@example.test`, name: "Test", role: "owner" })
      .returning();
    ids.push(userId);
    return userId;
  };
  const addPasskey = (userId: string) =>
    db.insert(schema.passkeys).values({ passkeyId: crypto.randomUUID(), userId, publicKey: "x" });

  beforeAll(async () => {
    // Sign in as a user who has a passkey.
    const me = await makeUser();
    await addPasskey(me);
    sessionToken = randomToken();
    await db.insert(schema.sessions).values({
      sessionId: sha256(sessionToken),
      userId: me,
      expiresAt: new Date(Date.now() + 60_000),
      verifiedAt: new Date(), // a passkey check just now (step-up)
    });
  });

  afterAll(async () => {
    sessionToken = undefined;
    await db.delete(schema.users).where(inArray(schema.users.userId, ids));
  });

  it("are only for users without a passkey, so no user can take over another's account", async () => {
    const { newSignInLink } = await import("@/app/actions/library");
    const fresh = await makeUser();
    expect((await newSignInLink(fresh))?.ok).toContain("/login/link/");

    const enrolled = await makeUser();
    await addPasskey(enrolled);
    expect((await newSignInLink(enrolled))?.error).toMatch(/already have a passkey/);
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.signInLinks)
      .where(eq(schema.signInLinks.userId, enrolled));
    expect(n).toBe(0);
  });
});

describe.runIf(reachable)("step-up", () => {
  let userId = "";
  let workspaceId = "";
  const values = { clientId: "step-up-id", clientSecret: "step-up-secret" };
  /** When this session last confirmed a passkey, as a Postgres interval ago. */
  const verified = (ago: string | null) =>
    db
      .update(schema.sessions)
      .set({ verifiedAt: ago === null ? null : sql`now() - ${ago}::interval` })
      .where(eq(schema.sessions.sessionId, sha256(sessionToken!)));

  beforeAll(async () => {
    [{ userId }] = await db
      .insert(schema.users)
      .values({ email: `passkeys-test-${crypto.randomUUID()}@example.test`, name: "Test", role: "owner" })
      .returning();
    [{ workspaceId }] = await db
      .insert(schema.workspaces)
      .values({ name: `passkeys-test-${crypto.randomUUID()}` })
      .returning();
    sessionToken = randomToken();
    await db
      .insert(schema.sessions)
      .values({ sessionId: sha256(sessionToken), userId, expiresAt: new Date(Date.now() + 60_000) });
  });

  afterAll(async () => {
    sessionToken = undefined;
    await db.delete(schema.workspaces).where(eq(schema.workspaces.workspaceId, workspaceId));
    await db.delete(schema.users).where(eq(schema.users.userId, userId));
  });

  it("revokes MCP tokens and other sessions when a passkey is removed", async () => {
    const { deletePasskey } = await import("@/app/actions/library");
    const { authenticate, createToken } = await import("@/lib/mcp-tokens");
    const header = `Bearer ${await createToken({ userId, workspaceId, name: "t", isDraftsOnly: false })}`;
    const old = sha256(sessionToken!);
    const lost = crypto.randomUUID();
    await db.insert(schema.passkeys).values([lost, crypto.randomUUID()].map((passkeyId) => ({ passkeyId, userId, publicKey: "x" })));
    expect((await authenticate(header))?.user.userId).toBe(userId);
    await deletePasskey(lost);
    expect(await authenticate(header)).toBeNull();
    expect(await db.select().from(schema.sessions).where(eq(schema.sessions.sessionId, old))).toEqual([]);
  });

  it("refuses credential changes without a passkey check in the last 5 minutes", async () => {
    const { deleteCredentials, saveCredentials } = await import("@/app/actions/accounts");
    for (const ago of [null, "6 minutes"]) {
      await verified(ago);
      expect(await saveCredentials(workspaceId, "x", values)).toEqual({ stepUp: true });
      expect(await deleteCredentials(workspaceId, "x")).toEqual({ stepUp: true });
    }
    const where = eq(schema.workspaceCredentials.workspaceId, workspaceId);
    expect(await db.select().from(schema.workspaceCredentials).where(where)).toEqual([]);
  });

  it("saves with a fresh one, and returns nothing secret", async () => {
    const { saveCredentials } = await import("@/app/actions/accounts");
    const { getCredential } = await import("@/lib/vault");
    await verified("1 minute");
    expect(await saveCredentials(workspaceId, "x", values)).toEqual({ ok: true });
    expect(await getCredential(workspaceId, "x")).toEqual(values);
    const [event] = await db
      .select()
      .from(schema.credentialEvents)
      .where(eq(schema.credentialEvents.workspaceId, workspaceId));
    expect(event).toMatchObject({ provider: "x", action: "set", userId });
  });

  it("won't let the browser write Mastodon registrations", async () => {
    const { saveCredentials } = await import("@/app/actions/accounts");
    await verified("1 minute");
    const res = await saveCredentials(workspaceId, "mastodon:https://evil.example", values);
    expect(res).toEqual({ error: "Unknown provider" });
  });

  it("gates adding users, sign-in links and passkeys", async () => {
    const { createUser, newSignInLink, passkeyRegisterOptions } = await import("@/app/actions/library");
    await verified("6 minutes");
    const email = `passkeys-test-${crypto.randomUUID()}@example.test`;
    const form = new FormData();
    form.set("email", email);
    expect((await createUser(undefined, form))?.error).toMatch(/passkey/);
    expect(await db.select().from(schema.users).where(eq(schema.users.email, email))).toEqual([]);
    expect((await newSignInLink(userId))?.error).toMatch(/passkey/);
    expect(await passkeyRegisterOptions()).toMatchObject({ stepUp: true });
  });

  it("gates removing users, accounts and workspaces", async () => {
    const { deleteUser } = await import("@/app/actions/library");
    const { disconnectAccount } = await import("@/app/actions/accounts");
    const { deleteWorkspace } = await import("@/app/actions/workspaces");
    const [other] = await db
      .insert(schema.users)
      .values({ email: `passkeys-test-${crypto.randomUUID()}@example.test`, name: "Other" })
      .returning();
    const [account] = await db
      .insert(schema.socialAccounts)
      .values({ workspaceId, network: "bluesky", providerAccountId: crypto.randomUUID(), name: "A" })
      .returning();
    const [spare] = await db
      .insert(schema.workspaces)
      .values({ name: `passkeys-test-${crypto.randomUUID()}` })
      .returning();
    const removeAll = async () => [
      await deleteUser(other.userId),
      await disconnectAccount(account.socialAccountId),
      await deleteWorkspace(spare.workspaceId),
    ];
    const left = async () => [
      ...(await db.select().from(schema.users).where(eq(schema.users.userId, other.userId))),
      ...(await db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.workspaceId, workspaceId))),
      ...(await db.select().from(schema.workspaces).where(eq(schema.workspaces.workspaceId, spare.workspaceId))),
    ];

    await verified("6 minutes");
    for (const res of await removeAll()) expect(res?.error).toMatch(/passkey/);
    expect(await left()).toHaveLength(3);

    await verified("1 minute");
    vi.stubEnv("ADMIN_EMAIL", other.email.toUpperCase());
    expect((await deleteUser(other.userId))?.error).toMatch(/ADMIN_EMAIL/);
    vi.unstubAllEnvs();
    for (const res of await removeAll()) expect(res?.error).toBeUndefined();
    expect(await left()).toEqual([]);
  });
});
