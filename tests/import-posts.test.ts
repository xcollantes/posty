/** CSV import against a real Postgres. Skipped when DATABASE_URL isn't reachable. */
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { CurrentUser } from "@/lib/auth";

process.env.DATABASE_URL ??= "postgres://posty:posty@localhost:5432/posty";

const { db, schema } = await import("@/lib/db");
const { importPosts } = await import("@/lib/import-posts");

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.runIf(reachable)("importing posts", () => {
  let workspaceId = "";
  let owner: CurrentUser;
  let writer: CurrentUser;
  const load = () => db.select().from(schema.posts).where(eq(schema.posts.workspaceId, workspaceId)).orderBy(schema.posts.createdAt);
  const run = (csv: string, schedule = false, user = owner) => importPosts(user, workspaceId, csv, schedule);

  beforeAll(async () => {
    [{ workspaceId }] = await db.insert(schema.workspaces).values({ name: `import-test-${crypto.randomUUID()}` }).returning();
    const makeUser = async (role: "owner" | "member") =>
      (await db.insert(schema.users).values({ email: `import-test-${crypto.randomUUID()}@example.test`, name: role, role, timezone: "UTC" }).returning())[0];
    owner = await makeUser("owner");
    writer = await makeUser("member");
    await db.insert(schema.workspaceMembers).values({ workspaceId, userId: writer.userId, canPublish: false });
    const account = (network: string, username: string) => ({ workspaceId, network, username, name: username, providerAccountId: `import-test-${crypto.randomUUID()}` });
    await db.insert(schema.socialAccounts).values([account("bluesky", "acme.test"), account("mastodon", "one"), account("mastodon", "two")]);
  });
  afterEach(async () => {
    await db.delete(schema.posts).where(eq(schema.posts.workspaceId, workspaceId));
  });
  afterAll(async () => {
    await db.delete(schema.socialAccounts).where(eq(schema.socialAccounts.workspaceId, workspaceId));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.workspaceId, workspaceId));
    for (const u of [owner, writer]) await db.delete(schema.users).where(eq(schema.users.userId, u.userId));
  });

  const CSV = "Text,Accounts,Scheduled_at,Tags\nfirst,bluesky;mastodon:@Two,2099-01-15 09:00,launch;news\n\nsecond,,,\n";

  it("adds drafts that remember their date, or schedules them when asked", async () => {
    expect(await run(CSV)).toEqual({ count: 2 });
    const drafts = await load();
    expect(drafts.map((p) => [p.status, p.scheduledAt?.toISOString(), p.content.parts[0].text])).toEqual([
      ["draft", "2099-01-15T09:00:00.000Z", "first"],
      ["draft", undefined, "second"],
    ]);
    expect(await db.select().from(schema.postTargets).where(eq(schema.postTargets.postId, drafts[0].postId))).toHaveLength(2);
    expect(await db.select().from(schema.postTags).where(eq(schema.postTags.postId, drafts[0].postId))).toHaveLength(2);

    expect(await run(CSV, true)).toEqual({ count: 2 });
    expect((await load()).map((p) => p.status).sort()).toEqual(["draft", "draft", "draft", "scheduled"]);
  });

  it("sends a writer's dated posts for approval", async () => {
    expect(await run(CSV, true, writer)).toEqual({ count: 2 });
    expect((await load()).map((p) => p.status).sort()).toEqual(["draft", "pending_approval"]);
  });

  it("adds nothing when any row has a mistake, and says which", async () => {
    const { count, error } = await run(
      "text,accounts,scheduled_at\nfine,bluesky,2099-01-15 09:00\na,mastodon,\nb,myspace,\nc,bluesky:other,\nd,bluesky,tomorrow\ne,bluesky,2001-01-01 09:00\n" +
        `${"x".repeat(400)},bluesky,2099-01-15 09:00\nf,,2099-01-15 09:00`,
      true,
    );
    expect(count).toBe(0);
    for (const problem of [/Row 3: .*matches 2 accounts/, /Row 4: "myspace" isn't a network/, /Row 5: No connected account/, /Row 6: "tomorrow"/, /Row 7: .*passed/, /Row 8: ./, /Row 9: choose/]) {
      expect(error).toMatch(problem);
    }
    expect(error).not.toMatch(/Row 2/);
    expect((await run("text,colour\nhi,red")).error).toMatch(/Unknown column: colour/);
    expect((await run("accounts\nbluesky")).error).toMatch(/at least text/);
    expect(await load()).toEqual([]);
  });
});
