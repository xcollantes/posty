/**
 * Worker integration tests against a real Postgres (compose.dev.yml).
 * Skipped when DATABASE_URL isn't reachable.
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.DATABASE_URL ??= "postgres://posty:posty@localhost:5432/posty";

// A fake thread-capable network whose behaviour each test scripts.
const calls: { text: string; replyTo?: string }[] = [];
const sentOptions: Record<string, string>[] = [];
let script: ((text: string) => void) | null = null;
let note: string | undefined;
let userId = "";
// What the server actions need from Next and the signed-in user.
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireUser: async () => ({ userId, timezone: "UTC", role: "owner" }), getUser: async () => null }));
vi.mock("@/lib/networks", async () => {
  const { NETWORKS } = await import("@/lib/networks/catalog");
  const fake = {
    id: "mastodon",
    info: NETWORKS.mastodon,
    connect: { kind: "form", fields: [], verify: async () => [] },
    async publish(_acct: unknown, part: { text: string }, ctx: { options: Record<string, string>; replyTo?: { parent: { id: string } } }) {
      calls.push({ text: part.text, replyTo: ctx.replyTo?.parent.id });
      sentOptions.push(ctx.options);
      script?.(part.text);
      return { id: `id-${calls.length}`, url: `https://example.social/${calls.length}`, note };
    },
  };
  const byHand = {
    ...fake,
    id: "patreon",
    info: NETWORKS.patreon,
    publish: async () => {
      throw new Error("publish must not run for a network finished by hand");
    },
  };
  return { networks: { mastodon: fake }, getNetwork: (id: string) => (id === "patreon" ? byHand : fake) };
});

const { db, schema } = await import("@/lib/db");
const { encryptFor, tokenAad } = await import("@/lib/vault");
const { NetworkError } = await import("@/lib/networks/http");
const { addRepeats, claimDue, failMissed, failStuck, publishTarget } = await import("@/lib/publisher");
const { markPosted, reschedulePost, retryPost } = await import("@/app/actions/posts");

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

let accountId = "";
let workspaceId = "";

async function makeAccount(providerAccountId: string, name: string) {
  const accessTokenEnc = await encryptFor(workspaceId, tokenAad("mastodon", providerAccountId, "access"), "token");
  const [a] = await db
    .insert(schema.socialAccounts)
    .values({ workspaceId, network: "mastodon", providerAccountId, name, accessTokenEnc })
    .returning();
  return a.socialAccountId;
}

/** A Patreon account whose token can't be decrypted, added to a post. */
async function addByHand(postId: string) {
  const [a] = await db
    .insert(schema.socialAccounts)
    .values({
      workspaceId,
      network: "patreon",
      providerAccountId: `extra-${crypto.randomUUID()}`,
      name: "My page",
      accessTokenEnc: "v1.unreadable",
    })
    .returning();
  const [t] = await db
    .insert(schema.postTargets)
    .values({ postId, socialAccountId: a.socialAccountId, options: { title: "Hello" } })
    .returning();
  return t.postTargetId;
}

async function makePost(texts: string[], accounts = 1) {
  const [post] = await db
    .insert(schema.posts)
    .values({
      workspaceId,
      status: "scheduled",
      scheduledAt: new Date(Date.now() - 1000),
      content: { parts: texts.map((text) => ({ text, mediaIds: [] })) },
    })
    .returning();
  const ids: string[] = [];
  for (let i = 0; i < accounts; i++) {
    const acct = i === 0 ? accountId : await makeAccount(`extra-${crypto.randomUUID()}`, "Extra");
    const [t] = await db.insert(schema.postTargets).values({ postId: post.postId, socialAccountId: acct }).returning();
    ids.push(t.postTargetId);
  }
  return { postId: post.postId, targetIds: ids };
}

const target = async (id: string) =>
  (await db.select().from(schema.postTargets).where(eq(schema.postTargets.postTargetId, id)))[0];
const post = async (id: string) => (await db.select().from(schema.posts).where(eq(schema.posts.postId, id)))[0];

describe.skipIf(!reachable)("publisher", () => {
  beforeAll(async () => {
    [{ workspaceId }] = await db.select().from(schema.workspaces).limit(1);
    [{ userId }] = await db
      .insert(schema.users)
      .values({ email: `publisher-test-${crypto.randomUUID()}@example.test`, name: "Test" })
      .returning();
    accountId = await makeAccount(`test-${crypto.randomUUID()}`, "Test");
  });

  beforeEach(async () => {
    calls.length = 0;
    sentOptions.length = 0;
    script = null;
    note = undefined;
    // Isolate: nothing else should be due while a test runs.
    await db.update(schema.posts).set({ status: "draft" }).where(eq(schema.posts.status, "scheduled"));
  });

  afterAll(async () => {
    await db.delete(schema.users).where(eq(schema.users.userId, userId));
    await db.delete(schema.socialAccounts).where(sql`provider_account_id like 'test-%' or provider_account_id like 'extra-%'`);
  });

  it("hands a repeating post's rule to one copy, and publishes only that when it's due", async () => {
    // Unique, because posts from earlier runs are still in the database.
    const text = `again ${crypto.randomUUID()}`;
    const { postId, targetIds } = await makePost([text]);
    const [tag] = await db.insert(schema.tags).values({ workspaceId, name: `repeat-${crypto.randomUUID()}` }).returning();
    await db.insert(schema.postTags).values({ postId, tagId: tag.tagId });
    await db.update(schema.postTargets).set({ options: { visibility: "unlisted" } }).where(eq(schema.postTargets.postTargetId, targetIds[0]));
    const rule = { every: "week" as const, until: null, timezone: "UTC" };
    await db.update(schema.posts).set({ repeatRule: rule }).where(eq(schema.posts.postId, postId));
    const copies = async () =>
      (await db.select().from(schema.posts).where(eq(schema.posts.workspaceId, workspaceId))).filter(
        (p) => p.postId !== postId && p.content.parts[0]?.text === text,
      );
    try {
      // Two workers at once still make one copy.
      await Promise.all([addRepeats(), addRepeats()]);
      await addRepeats();
      const [copy, ...rest] = await copies();
      expect(rest).toEqual([]);
      const original = await post(postId);
      expect(original.repeatRule).toBeNull();
      expect(copy).toMatchObject({ status: "scheduled", repeatRule: rule });
      // Posts go out on the minute.
      expect(Math.floor(+copy.scheduledAt! / 60_000)).toBe(Math.floor(+original.scheduledAt! / 60_000) + 7 * 24 * 60);
      const copied = await db.select().from(schema.postTargets).where(eq(schema.postTargets.postId, copy.postId));
      expect(copied).toMatchObject([{ socialAccountId: accountId, status: "pending", options: { visibility: "unlisted" } }]);
      expect(await db.select().from(schema.postTags).where(eq(schema.postTags.postId, copy.postId))).toHaveLength(1);
      expect(await claimDue(10)).toEqual(targetIds);
      await publishTarget(targetIds[0]);
      await addRepeats();
      expect(await copies()).toHaveLength(1);
    } finally {
      for (const c of await copies()) await db.delete(schema.posts).where(eq(schema.posts.postId, c.postId));
      await db.delete(schema.tags).where(eq(schema.tags.tagId, tag.tagId));
    }
  });

  it("makes the copy a draft when it couldn't be scheduled, and doesn't repeat drafts", async () => {
    const text = `no accounts left ${crypto.randomUUID()}`;
    const { postId } = await makePost([text]);
    const repeatRule = { every: "day" as const, until: null, timezone: "UTC" };
    await db.update(schema.posts).set({ repeatRule, status: "draft" }).where(eq(schema.posts.postId, postId));
    const copies = async () =>
      (await db.select().from(schema.posts).where(eq(schema.posts.workspaceId, workspaceId))).filter(
        (p) => p.postId !== postId && p.content.parts[0]?.text === text,
      );
    await addRepeats();
    expect(await copies()).toEqual([]);
    await db.update(schema.posts).set({ status: "failed" }).where(eq(schema.posts.postId, postId));
    await db.delete(schema.postTargets).where(eq(schema.postTargets.postId, postId));
    await addRepeats();
    expect(await copies()).toMatchObject([{ status: "draft", repeatRule }]);
    for (const c of await copies()) await db.delete(schema.posts).where(eq(schema.posts.postId, c.postId));
  });

  it("claims due targets once (SKIP LOCKED) and publishes a thread", async () => {
    const { postId, targetIds } = await makePost(["one", "two"]);
    const claimed = await claimDue(10);
    expect(claimed).toEqual(targetIds);
    expect(await claimDue(10)).toEqual([]);

    await publishTarget(targetIds[0]);
    expect(calls).toEqual([{ text: "one" }, { text: "two", replyTo: "id-1" }]);
    const t = await target(targetIds[0]);
    expect(t.status).toBe("published");
    expect(t.url).toBe("https://example.social/1");
    expect((await post(postId)).status).toBe("published");
  });

  it("posts the first comment with the post's own options", async () => {
    // Without them, a followers-only post got a public first comment.
    const { targetIds } = await makePost(["one"]);
    const options = { visibility: "private", firstComment: "more" };
    await db.update(schema.postTargets).set({ options }).where(eq(schema.postTargets.postTargetId, targetIds[0]));

    await claimDue(10);
    await publishTarget(targetIds[0]);

    expect(calls.map((c) => c.text)).toEqual(["one", "more"]);
    expect(sentOptions).toEqual([options, options]);
  });

  it("keeps a network's note on a published post", async () => {
    const { targetIds } = await makePost(["one"]);
    note = "Not public yet";
    await claimDue(10);
    await publishTarget(targetIds[0]);
    expect(await target(targetIds[0])).toMatchObject({ status: "published", error: "Not public yet" });
  });

  it("retries a retryable error when nothing went live", async () => {
    const { postId, targetIds } = await makePost(["hello"]);
    script = () => {
      throw new NetworkError("503", 503, true);
    };
    await claimDue(10);
    await publishTarget(targetIds[0]);
    const t = await target(targetIds[0]);
    expect(t.status).toBe("pending");
    expect(t.attemptCount).toBe(1);
    expect(t.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    expect((await post(postId)).status).toBe("scheduled");
    // Not due yet, so not claimable.
    expect(await claimDue(10)).toEqual([]);
  });

  it("never retries a thread that partly went live", async () => {
    const { targetIds } = await makePost(["one", "two"]);
    script = (text) => {
      if (text === "two") throw new NetworkError("503", 503, true);
    };
    await claimDue(10);
    await publishTarget(targetIds[0]);
    const t = await target(targetIds[0]);
    expect(t.status).toBe("failed");
    expect(t.providerPostId).toBe("id-1");
    expect(t.error).toMatch(/Partly published/);
  });

  it("rolls up to partial and flags reconnect on auth errors", async () => {
    const { postId, targetIds } = await makePost(["hi"], 2);
    await claimDue(10);
    await publishTarget(targetIds[0]);
    script = () => {
      throw new NetworkError("401", 401, false, true);
    };
    await publishTarget(targetIds[1]);
    expect((await target(targetIds[1])).status).toBe("failed");
    expect((await post(postId)).status).toBe("partial");
    const [extra] = await db
      .select()
      .from(schema.socialAccounts)
      .where(eq(schema.socialAccounts.socialAccountId, (await target(targetIds[1])).socialAccountId));
    expect(extra.needsReconnect).toBe(true);
  });

  it("fails targets stuck in publishing instead of re-posting", async () => {
    const { postId, targetIds } = await makePost(["stuck"]);
    await db
      .update(schema.postTargets)
      .set({ status: "publishing", lockedAt: new Date(Date.now() - 20 * 60_000) })
      .where(eq(schema.postTargets.postTargetId, targetIds[0]));
    await failStuck();
    expect((await target(targetIds[0])).status).toBe("failed");
    expect((await post(postId)).status).toBe("failed");
    expect(calls).toEqual([]);
  });

  it("fails posts overdue past the cutoff instead of publishing late", async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);
    const stale = await makePost(["stale"]);
    const fresh = await makePost(["fresh"]);
    // Saved just now with a past time: the user re-scheduled it, so it posts.
    const resaved = await makePost(["resaved"]);
    await db
      .update(schema.posts)
      .set({ scheduledAt: twoHoursAgo, updatedAt: twoHoursAgo })
      .where(eq(schema.posts.postId, stale.postId));
    await db.update(schema.posts).set({ scheduledAt: twoHoursAgo }).where(eq(schema.posts.postId, resaved.postId));
    await failMissed();
    expect((await target(stale.targetIds[0])).status).toBe("failed");
    expect((await post(stale.postId)).status).toBe("failed");
    expect((await target(fresh.targetIds[0])).status).toBe("pending");
    expect((await target(resaved.targetIds[0])).status).toBe("pending");
    expect((await claimDue(10)).sort()).toEqual([...fresh.targetIds, ...resaved.targetIds].sort());
  });

  describe("a network finished by hand", () => {
    const hook = vi.fn(async (..._args: [string, RequestInit]) => new Response("ok"));
    beforeEach(() => {
      hook.mockClear();
      vi.stubGlobal("fetch", hook);
      vi.stubEnv("NOTIFY_WEBHOOK_URL", "https://hooks.example.com/x");
      vi.stubEnv("APP_URL", "https://posty.example.com");
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });

    /** A due post on the fake network and on Patreon, both published. */
    async function duePost() {
      const { postId, targetIds } = await makePost(["hi"]);
      const byHandId = await addByHand(postId);
      await claimDue(10);
      await publishTarget(targetIds[0]);
      await publishTarget(byHandId);
      return { postId, sentId: targetIds[0], byHandId };
    }

    it("waits for you when due, with a reminder, and isn't called published", async () => {
      const { postId, sentId, byHandId } = await duePost();
      expect(await target(byHandId)).toMatchObject({ status: "todo", error: null, lockedAt: null, publishedAt: null });
      expect((await target(sentId)).status).toBe("published");
      expect((await post(postId)).status).toBe("scheduled");
      expect(hook).toHaveBeenCalledTimes(1);
      const { text } = JSON.parse(String(hook.mock.calls[0][1].body));
      expect(text).toBe(
        `Posty: time to post "Hello" to Patreon (My page). Finish it at https://posty.example.com/compose/${postId}`,
      );
      // It's neither due again nor treated as stuck or missed.
      expect(await claimDue(10)).toEqual([]);
      await failStuck();
      await failMissed();
      expect((await target(byHandId)).status).toBe("todo");
    });

    it("is published once you mark it as posted", async () => {
      const { postId, byHandId } = await duePost();
      await markPosted(byHandId);
      const t = await target(byHandId);
      expect(t.status).toBe("published");
      expect(t.publishedAt).toBeInstanceOf(Date);
      expect((await post(postId)).status).toBe("published");
    });

    it("can't mark a post that isn't waiting for you", async () => {
      const { postId, targetIds } = await makePost(["later"]);
      await markPosted(targetIds[0]);
      expect((await target(targetIds[0])).status).toBe("pending");
      expect((await post(postId)).status).toBe("scheduled");
    });

    it("lets another network's failure be retried first", async () => {
      const { postId, targetIds } = await makePost(["hi"]);
      const byHandId = await addByHand(postId);
      await claimDue(10);
      script = () => {
        throw new NetworkError("400", 400);
      };
      await publishTarget(byHandId);
      await publishTarget(targetIds[0]);
      expect((await post(postId)).status).toBe("failed");

      script = null;
      await retryPost(postId);
      // The waiting target isn't queued (or announced) a second time.
      expect(await claimDue(10)).toEqual(targetIds);
      await publishTarget(targetIds[0]);
      expect((await target(byHandId)).status).toBe("todo");
      expect((await post(postId)).status).toBe("scheduled");
    });

    it("reminds you again when the post is moved to a new time", async () => {
      const { postId, sentId, byHandId } = await duePost();
      const later = new Date(Date.now() + 3_600_000);
      expect(await reschedulePost(postId, later.toISOString())).toEqual({ ok: true });
      expect((await target(byHandId)).status).toBe("pending");
      expect((await target(sentId)).status).toBe("published");
      expect(await claimDue(10)).toEqual([]);
    });
  });
});
