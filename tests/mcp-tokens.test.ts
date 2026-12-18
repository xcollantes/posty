/**
 * MCP tokens through the real route: each reaches one workspace, with its
 * user's rights. Skipped when DATABASE_URL isn't reachable.
 */
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CurrentUser } from "@/lib/auth";

process.env.DATABASE_URL ??= "postgres://posty:posty@localhost:5432/posty";
delete process.env.MCP_TOKEN;

let me: CurrentUser;
let fresh = true;
vi.mock("@/lib/auth", () => ({
  STEP_UP: "passkey",
  stepUpFresh: async () => fresh,
  getUser: async () => me,
  requireUser: async () => me,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { db, schema } = await import("@/lib/db");
const { createToken } = await import("@/lib/mcp-tokens");
const { createMcpToken, revokeMcpToken } = await import("@/app/actions/library");
const { POST } = await import("@/app/api/mcp/route");

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const future = () => new Date(Date.now() + 86_400_000).toISOString();

async function rpc(token: string, method: string, params: object = {}, address = "test") {
  return POST(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "X-Forwarded-For": address,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
}

async function result(response: Response) {
  expect(response.status).toBe(200);
  const body = await response.text();
  const frame = body.split("\n").find((line) => line.startsWith("data:"));
  const message = JSON.parse(frame ? frame.slice(5) : body);
  return message.result ?? { isError: true, content: [{ text: message.error.message }] };
}

async function call(token: string, name: string, args: object = {}) {
  const { isError, content } = await result(await rpc(token, "tools/call", { name, arguments: args }));
  const text = content[0].text as string;
  return { isError: Boolean(isError), text, data: isError ? null : JSON.parse(text) };
}

async function ok(token: string, name: string, args: object = {}) {
  const res = await call(token, name, args);
  expect(res.isError, res.text).toBe(false);
  return res.data;
}

async function refused(token: string, name: string, args: object, pattern: RegExp) {
  const res = await call(token, name, args);
  expect(res.isError, `${name} should be refused`).toBe(true);
  expect(res.text).toMatch(pattern);
}

const toolNames = async (token: string) =>
  ((await result(await rpc(token, "tools/list"))).tools as { name: string }[]).map((t) => t.name);

describe.runIf(reachable)("MCP tokens", () => {
  const ws = { a: "", b: "" };
  const users = {} as Record<"owner" | "writer", CurrentUser>;
  const tokens = { owner: "", writer: "", drafts: "", other: "" };
  let account = "";
  let media = "";

  const post = (token: string, extra: object = {}) =>
    ok(token, "create_post", { workspaceId: ws.a, parts: [{ text: "hi" }], targets: [{ accountId: account }], ...extra });
  const statusOf = async (postId: string) =>
    (await db.select().from(schema.posts).where(eq(schema.posts.postId, postId)))[0].status;

  beforeAll(async () => {
    for (const key of ["a", "b"] as const) {
      const [row] = await db.insert(schema.workspaces).values({ name: `token-test-${crypto.randomUUID()}` }).returning();
      ws[key] = row.workspaceId;
    }
    for (const key of ["owner", "writer"] as const) {
      const [row] = await db
        .insert(schema.users)
        .values({ email: `token-test-${crypto.randomUUID()}@example.test`, name: key, role: key === "owner" ? "owner" : "member" })
        .returning();
      users[key] = row;
    }
    await db.insert(schema.workspaceMembers).values({ workspaceId: ws.a, userId: users.writer.userId, canPublish: false });
    const make = (userId: string, workspaceId: string, isDraftsOnly = false) =>
      createToken({ userId, workspaceId, name: "test", isDraftsOnly });
    tokens.owner = await make(users.owner.userId, ws.a);
    tokens.writer = await make(users.writer.userId, ws.a);
    tokens.drafts = await make(users.owner.userId, ws.a, true);
    // The same owner, but for the other workspace: being an owner isn't enough.
    tokens.other = await make(users.owner.userId, ws.b);
    const [a] = await db
      .insert(schema.socialAccounts)
      .values({ workspaceId: ws.a, network: "mastodon", providerAccountId: `token-test-${crypto.randomUUID()}`, name: "A" })
      .returning();
    account = a.socialAccountId;
    const [m] = await db
      .insert(schema.media)
      .values({ workspaceId: ws.a, fileName: `${crypto.randomUUID()}.png`, originalName: "x", mime: "image/png", sizeBytes: 1 })
      .returning();
    media = m.mediaId;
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

  it("sees only its own workspace", async () => {
    expect((await ok(tokens.owner, "list_workspaces")).map((w: { workspaceId: string }) => w.workspaceId)).toEqual([ws.a]);
    await refused(tokens.owner, "list_accounts", { workspaceId: ws.b }, /can't use that workspace/);
  });

  it("can't reach another workspace's rows with any tool", async () => {
    const { postId } = await post(tokens.owner);
    const { snippetId } = await ok(tokens.owner, "create_snippet", { workspaceId: ws.a, kind: "template", name: "n", body: "b" });
    const { ideaGroupId } = await ok(tokens.owner, "create_idea_group", { workspaceId: ws.a, name: "g" });
    const { ideaId } = await ok(tokens.owner, "create_idea", { workspaceId: ws.a, title: "i" });
    await ok(tokens.owner, "add_queue_slots", { workspaceId: ws.a, days: [1], time: "09:00" });
    const [{ queueSlotId }] = await db.select().from(schema.queueSlots).where(eq(schema.queueSlots.workspaceId, ws.a));
    const b = { workspaceId: ws.b };
    const attempts: Record<string, object> = {
      get_post: { postId },
      edit_post: { postId, parts: [{ text: "hacked" }] },
      publish_post: { postId },
      retry_post: { postId },
      delete_post: { postId },
      update_media: { mediaId: media, altText: "hacked" },
      delete_media: { mediaId: media },
      update_snippet: { snippetId, name: "hacked" },
      delete_snippet: { snippetId },
      delete_queue_slot: { queueSlotId },
      update_idea: { ideaId, title: "hacked" },
      delete_idea: { ideaId },
      delete_idea_group: { ideaGroupId },
    };
    for (const [name, args] of Object.entries(attempts)) await refused(tokens.other, name, args, /not found/);
    await refused(tokens.other, "create_post", { ...b, ideaId }, /not found/);
    await refused(tokens.other, "create_idea", { ...b, title: "x", ideaGroupId }, /not found/);
    await refused(tokens.other, "create_post", { ...b, parts: [{ text: "x", mediaIds: [media] }] }, /Unknown media/);
    await refused(tokens.other, "create_idea", { ...b, title: "x", mediaIds: [media] }, /./);

    // Every tool that names a row is covered above, so a new one fails here until it's added.
    const { tools } = await result(await rpc(tokens.owner, "tools/list"));
    const byRow = (tools as { name: string; inputSchema: { required?: string[] } }[])
      .filter((t) => t.inputSchema.required?.some((k) => k.endsWith("Id") && k !== "workspaceId"))
      .map((t) => t.name);
    expect(Object.keys(attempts).sort()).toEqual(byRow.sort());
  });

  it("with drafts only, can write drafts and nothing else", async () => {
    const names = await toolNames(tokens.drafts);
    expect(names).toContain("create_post");
    expect(names).not.toContain("publish_post");
    expect(names).not.toContain("retry_post");
    await refused(tokens.drafts, "publish_post", { postId: crypto.randomUUID() }, /./);
    await refused(tokens.drafts, "create_post", { workspaceId: ws.a, parts: [{ text: "x" }], mode: "schedule", scheduledAt: future() }, /./);
    await refused(tokens.drafts, "create_post", { workspaceId: ws.a, parts: [{ text: "x" }], mode: "queue" }, /./);

    const draft = await post(tokens.drafts, { scheduledAt: future() });
    expect(draft.status).toBe("draft");
    expect((await ok(tokens.drafts, "edit_post", { postId: draft.postId, scheduledAt: future() })).status).toBe("draft");

    const live = await post(tokens.owner, { mode: "schedule", scheduledAt: future(), parts: [{ text: "hi", mediaIds: [media] }] });
    await refused(tokens.drafts, "edit_post", { postId: live.postId, parts: [{ text: "x" }] }, /only change drafts/);
    await refused(tokens.drafts, "delete_post", { postId: live.postId }, /only change drafts/);
    await refused(tokens.drafts, "update_media", { mediaId: media, altText: "x" }, /approved post/);
    expect(await statusOf(live.postId)).toBe("scheduled");
    await ok(tokens.owner, "delete_post", { postId: live.postId });
  });

  it("sends a writer's posts for approval, and won't retry for them", async () => {
    const scheduled = await post(tokens.writer, { mode: "schedule", scheduledAt: future() });
    expect(scheduled.status).toBe("pending_approval");
    const draft = await post(tokens.writer);
    expect((await ok(tokens.writer, "publish_post", { postId: draft.postId })).status).toBe("pending_approval");
    await db.update(schema.posts).set({ status: "failed" }).where(eq(schema.posts.postId, draft.postId));
    await db.update(schema.postTargets).set({ status: "failed" }).where(eq(schema.postTargets.postId, draft.postId));
    await refused(tokens.writer, "retry_post", { postId: draft.postId }, /can't publish/);
    expect(await statusOf(draft.postId)).toBe("failed");
  });

  it("logs each change once, with the token's name", async () => {
    const { postId } = await post(tokens.owner);
    await ok(tokens.owner, "get_post", { postId });
    await ok(tokens.owner, "delete_post", { postId });
    const log = await db.select().from(schema.activityEvents).where(eq(schema.activityEvents.postId, postId)).orderBy(schema.activityEvents.createdAt);
    expect(log.map((e) => [e.action, e.via, e.userId])).toEqual([
      ["draft", "test", users.owner.userId],
      ["delete", "test", users.owner.userId],
    ]);
  });

  describe("making and revoking", () => {
    const form = (workspaceId: string) => {
      const f = new FormData();
      f.set("name", "Laptop");
      f.set("workspaceId", workspaceId);
      return f;
    };
    const mine = () => db.select().from(schema.mcpTokens).where(eq(schema.mcpTokens.userId, users.writer.userId));

    it("needs a passkey check and a workspace you're in", async () => {
      me = users.writer;
      const before = await mine();
      fresh = false;
      expect(await createMcpToken(undefined, form(ws.a))).toEqual({ error: "passkey" });
      expect(await revokeMcpToken(before[0].mcpTokenId)).toEqual({ error: "passkey" });
      fresh = true;
      expect((await createMcpToken(undefined, form(ws.b)))?.error).toMatch(/Unknown workspace/);
      expect(await mine()).toEqual(before);
    });

    it("works until it's revoked, and only its user or an owner can do that", async () => {
      me = users.writer;
      const token = (await createMcpToken(undefined, form(ws.a)))!.ok!.match(/posty_\S+/)![0];
      const row = (await mine()).find((t) => t.name === "Laptop")!;
      expect(JSON.stringify(row)).not.toContain(token.slice(6));
      expect(row.lastUsedAt).toBeNull();
      await ok(token, "list_workspaces");
      expect((await mine()).find((t) => t.name === "Laptop")!.lastUsedAt).not.toBeNull();

      me = { ...users.writer, userId: crypto.randomUUID() };
      await revokeMcpToken(row.mcpTokenId);
      await ok(token, "list_workspaces");
      me = users.owner;
      await revokeMcpToken(row.mcpTokenId);
      expect((await rpc(token, "tools/list")).status).toBe(401);
    });

    it("stops when its user leaves the workspace", async () => {
      await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, users.writer.userId));
      expect((await rpc(tokens.writer, "tools/list")).status).toBe(401);
    });
  });

  it("slows down guessing from one address without locking out good tokens", async () => {
    const statuses = [];
    for (let i = 0; i < 21; i++) statuses.push((await rpc(`posty_guess${i}`, "tools/list", {}, "203.0.113.9")).status);
    expect(statuses.slice(0, 20)).toEqual(Array(20).fill(401));
    expect(statuses[20]).toBe(429);
    expect((await rpc("posty_guess", "tools/list", {}, "203.0.113.10")).status).toBe(401);
    expect((await rpc(tokens.owner, "tools/list", {}, "203.0.113.9")).status).toBe(200);
  });
});
