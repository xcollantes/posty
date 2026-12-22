/**
 * Roles, workspace membership and approvals, through the real server actions
 * against a real Postgres (compose.dev.yml). Skipped when DATABASE_URL isn't
 * reachable.
 */
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CurrentUser } from "@/lib/auth";

process.env.DATABASE_URL ??= "postgres://posty:posty@localhost:5432/posty";

let me: CurrentUser;
let cookie: string | undefined;
vi.mock("@/lib/auth", () => ({
  STEP_UP: "passkey",
  stepUpFresh: async () => true,
  getUser: async () => me,
  requireUser: async () => me,
  requireOwner: async () => {
    if (me.role !== "owner") throw new Error("Only an owner can do this");
    return me;
  },
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (cookie ? { value: cookie } : undefined) }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));

const { db, schema } = await import("@/lib/db");
const posts = await import("@/app/actions/posts");
const library = await import("@/app/actions/library");
const ideas = await import("@/app/actions/ideas");
const accounts = await import("@/app/actions/accounts");
const workspaces = await import("@/app/actions/workspaces");
const { activeWorkspaceId, listWorkspaces } = await import("@/lib/workspaces");
const { claimDue } = await import("@/lib/publisher");
const { decryptFor, encryptFor, tokenAad } = await import("@/lib/vault");
const { networks } = await import("@/lib/networks");

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const future = () => new Date(Date.now() + 86_400_000).toISOString();

describe.runIf(reachable)("access", () => {
  const ws = { a: "", b: "" };
  const users = {} as Record<"owner" | "writer" | "publisher" | "outsider", CurrentUser>;
  let account = "";

  const save = (extra: Partial<Parameters<typeof posts.savePost>[0]> = {}) =>
    posts.savePost({
      workspaceId: ws.a,
      parts: [{ text: "hi", mediaIds: [] }],
      targets: [{ socialAccountId: account, override: null, options: {} }],
      tagIds: [],
      mode: "schedule",
      scheduledAt: future(),
      ...extra,
    });
  const saved = async (extra: Parameters<typeof save>[0] = {}) => {
    const res = await save(extra);
    if (!res.ok) throw new Error(res.error);
    return res;
  };
  const load = async (postId: string) => (await db.select().from(schema.posts).where(eq(schema.posts.postId, postId))).at(0);
  const version = async (postId: string) => (await load(postId))!.updatedAt.toISOString();

  beforeAll(async () => {
    for (const key of ["a", "b"] as const) {
      const [row] = await db.insert(schema.workspaces).values({ name: `access-test-${key}-${crypto.randomUUID()}` }).returning();
      ws[key] = row.workspaceId;
    }
    for (const key of ["owner", "writer", "publisher", "outsider"] as const) {
      const [row] = await db
        .insert(schema.users)
        .values({ email: `access-test-${key}-${crypto.randomUUID()}@example.test`, name: key, role: key === "owner" ? "owner" : "member" })
        .returning();
      users[key] = row;
    }
    await db.insert(schema.workspaceMembers).values([
      { workspaceId: ws.a, userId: users.writer.userId, canPublish: false },
      { workspaceId: ws.a, userId: users.publisher.userId, canPublish: true },
      { workspaceId: ws.b, userId: users.outsider.userId, canPublish: true },
    ]);
    const [row] = await db
      .insert(schema.socialAccounts)
      .values({ workspaceId: ws.a, network: "mastodon", providerAccountId: `access-test-${crypto.randomUUID()}`, name: "A" })
      .returning();
    account = row.socialAccountId;
  });

  beforeEach(() => {
    cookie = undefined;
    me = users.owner;
  });

  afterAll(async () => {
    const ids = [ws.a, ws.b];
    await db.delete(schema.posts).where(inArray(schema.posts.workspaceId, ids));
    await db.delete(schema.ideas).where(inArray(schema.ideas.workspaceId, ids));
    await db.delete(schema.media).where(inArray(schema.media.workspaceId, ids));
    await db.delete(schema.socialAccounts).where(inArray(schema.socialAccounts.workspaceId, ids));
    await db.delete(schema.workspaces).where(inArray(schema.workspaces.workspaceId, ids));
    await db.delete(schema.users).where(inArray(schema.users.userId, Object.values(users).map((u) => u.userId)));
  });

  describe("workspaces", () => {
    it("members see only theirs, whatever the cookie says", async () => {
      me = users.writer;
      expect((await listWorkspaces()).map((w) => w.workspaceId)).toEqual([ws.a]);
      cookie = ws.b;
      expect(await activeWorkspaceId()).toBe(ws.a);
      me = users.owner;
      expect(await activeWorkspaceId()).toBe(ws.b);
    });

    it("sends someone in none to a page that says so", async () => {
      me = { ...users.writer, userId: crypto.randomUUID() };
      await expect(activeWorkspaceId()).rejects.toThrow("redirect /no-access");
    });
  });

  describe("someone from another workspace", () => {
    it("can't change anything by its id", async () => {
      const { postId } = await saved({ mode: "draft" });
      const value = { workspaceId: ws.a };
      const [media] = await db
        .insert(schema.media)
        .values({ ...value, fileName: `${crypto.randomUUID()}.png`, originalName: "x", mime: "image/png", sizeBytes: 1, altText: "alt" })
        .returning();
      const [snippet] = await db.insert(schema.snippets).values({ ...value, kind: "template", name: "n", body: "b" }).returning();
      const [tag] = await db.insert(schema.tags).values({ ...value, name: "t" }).returning();
      const [slot] = await db.insert(schema.queueSlots).values({ ...value, dayOfWeek: 1, time: "09:00" }).returning();
      const [group] = await db.insert(schema.ideaGroups).values({ ...value, name: "g" }).returning();
      const [idea] = await db.insert(schema.ideas).values({ ...value, title: "i", ideaGroupId: group.ideaGroupId }).returning();
      const [target] = await db.select().from(schema.postTargets).where(eq(schema.postTargets.postId, postId));
      await db.update(schema.postTargets).set({ status: "todo" }).where(eq(schema.postTargets.postTargetId, target.postTargetId));
      const snapshot = async () =>
        Promise.all(
          [schema.posts, schema.media, schema.snippets, schema.tags, schema.queueSlots, schema.ideas, schema.ideaGroups].map((t) =>
            db.select().from(t).where(eq(t.workspaceId, ws.a)),
          ),
        );
      const targets = () => db.select().from(schema.postTargets).where(eq(schema.postTargets.postId, postId));
      const before = [await snapshot(), await targets()];

      me = users.outsider;
      expect(await save()).toMatchObject({ ok: false, error: expect.stringMatching(/access/) });
      expect(await save({ postId })).toMatchObject({ ok: false });
      expect(await save({ postId, workspaceId: ws.b, targets: [], mode: "draft" })).toMatchObject({ ok: false });
      expect(await posts.duplicatePost(postId)).toBeNull();
      expect(await posts.reschedulePost(postId, future())).toMatchObject({ ok: false });
      expect((await posts.approvePost(postId, await version(postId))).error).toBe("Post not found");
      await posts.retryPost(postId);
      await posts.markPosted(target.postTargetId);
      await posts.deletePost(postId);
      await library.updateAltText(media.mediaId, "hacked");
      expect((await library.deleteMedia(media.mediaId)).error).toBeTruthy();
      await library.deleteSnippet(snippet.snippetId);
      await library.deleteTag(tag.tagId);
      await library.deleteQueueSlot(slot.queueSlotId);
      await ideas.moveIdea(idea.ideaId, "");
      await ideas.removeIdea(idea.ideaId);
      await ideas.removeIdeaGroup(group.ideaGroupId);
      await expect(ideas.ideaToPost(idea.ideaId)).rejects.toThrow("redirect /ideas");
      const form = new FormData();
      form.set("ideaId", idea.ideaId);
      form.set("title", "hacked");
      expect((await ideas.saveIdeaForm(undefined, form))?.error).toBeTruthy();

      expect([await snapshot(), await targets()]).toEqual(before);

      // The same calls work for a member, so the checks above test something.
      me = users.writer;
      await library.deleteSnippet(snippet.snippetId);
      await ideas.removeIdea(idea.ideaId);
      await library.deleteQueueSlot(slot.queueSlotId);
      const after = await snapshot();
      expect([after[2], after[4], after[5]]).toEqual([[], [], []]);
    });
  });

  it("keeps accounts, users and workspaces for owners", async () => {
    me = users.publisher;
    const form = new FormData();
    for (const call of [
      () => accounts.disconnectAccount(account),
      () => accounts.setAccountActive(account, false),
      () => accounts.moveAccount(account, ws.b),
      () => accounts.refreshAccount(account),
      () => accounts.connectWithForm("bluesky", {}),
      () => accounts.saveCredentials(ws.a, "x", {}),
      () => accounts.deleteCredentials(ws.a, "x"),
      () => workspaces.createWorkspace(undefined, form),
      () => workspaces.renameWorkspace(ws.a, undefined, form),
      () => workspaces.deleteWorkspace(ws.a),
      () => library.createUser(undefined, form),
      () => library.saveUserAccess(users.publisher.userId, undefined, form),
      () => library.newSignInLink(users.owner.userId),
      () => library.deleteUser(users.owner.userId),
    ]) {
      await expect(call()).rejects.toThrow(/owner/);
    }
  });

  it("stores a DeviantArt session encrypted, for owners only", async () => {
    const providerAccountId = `access-test-${crypto.randomUUID()}`;
    const [{ id }] = await db
      .insert(schema.socialAccounts)
      .values({ workspaceId: ws.a, network: "deviantart", providerAccountId, name: "Me", username: "Me", meta: { tiers: [] } })
      .returning({ id: schema.socialAccounts.socialAccountId });
    const meta = async () =>
      (await db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.socialAccountId, id)))[0].meta;
    const cookie = { name: "userinfo", value: encodeURIComponent('x;{"username":"me"}'), domain: ".deviantart.com" };
    const file = JSON.stringify({ cookies: [cookie] });

    me = users.publisher;
    await expect(accounts.saveDeviantArtSession(id, file)).rejects.toThrow("Only an owner");
    me = users.owner;
    expect(await accounts.saveDeviantArtSession(account, file)).toEqual({ error: "Account not found" });
    expect(await accounts.saveDeviantArtSession(id, file)).toEqual({});
    const saved = await meta();
    expect(saved).toEqual({ tiers: [], webSessionEnc: expect.stringMatching(/^v1\./), webSessionSavedAt: expect.any(String) });
    const aad = tokenAad("deviantart", providerAccountId, "web-session");
    expect(JSON.parse(await decryptFor(ws.a, aad, String(saved.webSessionEnc)))).toMatchObject([cookie]);

    // A refresh that read the account before the removal must not restore it.
    vi.spyOn(networks.deviantart, "refresh").mockResolvedValue({ accessToken: "t" });
    vi.spyOn(networks.deviantart, "refreshMeta").mockImplementation(async () => {
      expect(await accounts.saveDeviantArtSession(id, null)).toEqual({});
      return { tiers: ["new"] };
    });
    await db.update(schema.socialAccounts).set({ accessTokenEnc: await encryptFor(ws.a, tokenAad("deviantart", providerAccountId, "access"), "t") }).where(eq(schema.socialAccounts.socialAccountId, id));
    expect(await accounts.refreshAccount(id)).toEqual({});
    vi.restoreAllMocks();
    expect(await meta()).toEqual({ tiers: ["new"] });
  });

  it("lets an owner change someone's role and workspaces, but not their own", async () => {
    const form = new FormData();
    form.set("role", "member");
    expect((await library.saveUserAccess(users.outsider.userId, undefined, form))?.error).toMatch(/at least one/);
    form.set(`access:${ws.a}`, "write");
    expect(await library.saveUserAccess(users.outsider.userId, undefined, form)).toEqual({ ok: "Saved" });
    const rows = () => db.select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, users.outsider.userId));
    expect(await rows()).toEqual([{ workspaceId: ws.a, userId: users.outsider.userId, canPublish: false }]);
    form.set(`access:${ws.a}`, "");
    form.set(`access:${ws.b}`, "publish");
    await library.saveUserAccess(users.outsider.userId, undefined, form);
    expect(await rows()).toEqual([{ workspaceId: ws.b, userId: users.outsider.userId, canPublish: true }]);
    expect((await library.saveUserAccess(users.owner.userId, undefined, form))?.error).toMatch(/your own/);
    vi.stubEnv("ADMIN_EMAIL", users.publisher.email);
    expect((await library.saveUserAccess(users.publisher.userId, undefined, form))?.error).toMatch(/ADMIN_EMAIL/);
    vi.unstubAllEnvs();
  });

  describe("approval", () => {
    it("holds a writer's post until someone who can publish approves it", async () => {
      me = users.writer;
      const { postId, status } = await saved({ mode: "now", scheduledAt: null });
      expect(status).toBe("pending_approval");
      expect((await load(postId))!.scheduledAt).toBeNull();
      expect(await claimDue(50)).toEqual([]);
      expect((await posts.approvePost(postId, await version(postId))).error).toMatch(/can't approve/);

      me = users.publisher;
      expect(await posts.approvePost(postId, await version(postId))).toEqual({});
      expect((await load(postId))!.status).toBe("scheduled");
      expect(await claimDue(50)).toHaveLength(1);
      const log = await db.select().from(schema.activityEvents).where(eq(schema.activityEvents.postId, postId)).orderBy(schema.activityEvents.createdAt);
      expect(log.map((e) => [e.action, e.userId])).toEqual([
        ["submit", users.writer.userId],
        ["approve", users.publisher.userId],
      ]);
      await db.update(schema.postTargets).set({ status: "failed" }).where(eq(schema.postTargets.postId, postId));
    });

    it("won't approve a version the approver hasn't seen", async () => {
      me = users.writer;
      const { postId } = await saved();
      const seen = await version(postId);
      await new Promise((r) => setTimeout(r, 5));
      await saved({ postId, parts: [{ text: "something else", mediaIds: [] }] });
      me = users.publisher;
      expect((await posts.approvePost(postId, seen)).error).toMatch(/changed/);
      expect((await load(postId))!.status).toBe("pending_approval");
    });

    it("won't approve a post whose time has passed", async () => {
      me = users.writer;
      const { postId } = await saved({ scheduledAt: new Date(Date.now() - 60_000).toISOString() });
      me = users.publisher;
      expect((await posts.approvePost(postId, await version(postId))).error).toMatch(/passed/);
    });

    it("sends an approved post back for approval when a writer edits it, and stops them moving it", async () => {
      me = users.publisher;
      const { postId, status } = await saved();
      expect(status).toBe("scheduled");
      me = users.writer;
      expect(await posts.reschedulePost(postId, new Date(0).toISOString())).toMatchObject({ ok: false });
      expect((await saved({ postId })).status).toBe("pending_approval");
    });

    it("doesn't let a writer change the alt text under an approval", async () => {
      const [media] = await db
        .insert(schema.media)
        .values({ workspaceId: ws.a, fileName: `${crypto.randomUUID()}.png`, originalName: "x", mime: "image/png", sizeBytes: 1 })
        .returning();
      const alt = async () => (await db.select().from(schema.media).where(eq(schema.media.mediaId, media.mediaId)))[0].altText;
      me = users.writer;
      const { postId } = await saved({ parts: [{ text: "hi", mediaIds: [media.mediaId] }] });
      const seen = await version(postId);
      expect(await library.updateAltText(media.mediaId, "new")).toEqual({});
      me = users.publisher;
      // It changed after the approver looked, so they have to look again.
      expect((await posts.approvePost(postId, seen)).error).toMatch(/changed/);
      expect(await posts.approvePost(postId, await version(postId))).toEqual({});
      me = users.writer;
      for (const id of [media.mediaId, media.mediaId.toUpperCase()]) {
        expect((await library.updateAltText(id, "sneaky")).error).toMatch(/approved post/);
        expect((await library.deleteMedia(id)).error).toMatch(/Used by/);
      }
      // Retry sends a failed post without another approval.
      await db.update(schema.posts).set({ status: "failed" }).where(eq(schema.posts.postId, postId));
      expect((await library.updateAltText(media.mediaId, "sneaky")).error).toMatch(/approved post/);
      expect(await alt()).toBe("new");
      me = users.publisher;
      expect(await library.updateAltText(media.mediaId, "fine")).toEqual({});
      expect(await alt()).toBe("fine");
    });

    it("won't move a post that was approved while the writer was moving it", async () => {
      me = users.writer;
      const { postId } = await saved();
      const before = (await load(postId))!.scheduledAt;
      // Hold the row like an approval in progress, so the move waits behind it.
      let moving: Promise<unknown>;
      await db.transaction(async (tx) => {
        await tx.update(schema.posts).set({ status: "scheduled" }).where(eq(schema.posts.postId, postId));
        moving = posts.reschedulePost(postId, new Date(0).toISOString());
        await vi.waitFor(async () => {
          const [{ n }] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from pg_locks where not granted`);
          expect(n).toBeGreaterThan(0);
        });
      });
      expect(await moving!).toMatchObject({ ok: false, error: expect.stringMatching(/changed/) });
      expect((await load(postId))!.scheduledAt).toEqual(before);
    });

    it("doesn't let a writer retry a failed post", async () => {
      me = users.publisher;
      const { postId } = await saved();
      await db.update(schema.posts).set({ status: "failed" }).where(eq(schema.posts.postId, postId));
      await db.update(schema.postTargets).set({ status: "failed" }).where(eq(schema.postTargets.postId, postId));
      me = users.writer;
      await posts.retryPost(postId);
      expect((await load(postId))!.status).toBe("failed");
    });
  });
});
