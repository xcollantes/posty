/** Posts page order against a real Postgres. Skipped when DATABASE_URL isn't reachable. */
import { eq, sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

process.env.DATABASE_URL ??= "postgres://posty:posty@localhost:5432/posty";

let workspaceId = "";
vi.mock("@/lib/workspaces", () => ({
  requireWorkspace: async () => ({ user: { timezone: "UTC" }, workspaceId, canPublish: true }),
}));
vi.mock("@/app/(app)/posts/ApproveButton", () => ({ ApproveButton: () => null }));
vi.mock("@/app/(app)/posts/PostActions", () => ({ PostActions: () => null }));

const { db, schema } = await import("@/lib/db");
const { default: PostsPage } = await import("@/app/(app)/posts/page");

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

async function order(params: Record<string, string>) {
  const page = await PostsPage({ params: Promise.resolve({}), searchParams: Promise.resolve(params) });
  return [...renderToStaticMarkup(page).matchAll(/post-(\w+)/g)].map((m) => m[1]);
}

describe.runIf(reachable)("posts page order", () => {
  beforeAll(async () => {
    const [row] = await db.insert(schema.workspaces).values({ name: "posts-page-test" }).returning();
    workspaceId = row.workspaceId;
    const day = (n: number) => new Date(Date.UTC(2030, 0, n));
    // Edit times run against the dates, so sorting by the wrong one fails.
    const rows = [
      { name: "late", scheduledAt: day(20), updatedAt: day(1) },
      { name: "early", scheduledAt: day(10), updatedAt: day(2) },
      { name: "undatedOld", scheduledAt: null, updatedAt: day(3) },
      { name: "undatedNew", scheduledAt: null, updatedAt: day(4) },
    ];
    await db.insert(schema.posts).values(
      ["scheduled", "pending_approval", "draft", "published", "failed"].flatMap((status) =>
        rows.map(({ name, ...dates }) => ({
          ...dates,
          workspaceId,
          status,
          content: { parts: [{ text: `post-${name}`, mediaIds: [] }] },
        })),
      ),
    );
  });

  afterAll(async () => {
    await db.delete(schema.posts).where(eq(schema.posts.workspaceId, workspaceId));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.workspaceId, workspaceId));
  });

  const ASC = ["early", "late", "undatedOld", "undatedNew"];
  const DESC = ["late", "early", "undatedNew", "undatedOld"];

  it.each([
    ["scheduled", ASC],
    ["approval", ASC],
    ["drafts", DESC],
    ["published", DESC],
    ["failed", DESC],
  ])("sorts %s by date, both ways", async (status, byDefault) => {
    expect(await order({ status })).toEqual(byDefault);
    expect(await order({ status, sort: "asc" })).toEqual(ASC);
    expect(await order({ status, sort: "desc" })).toEqual(DESC);
    expect(await order({ status, sort: "bogus" })).toEqual(byDefault);
  });
});
