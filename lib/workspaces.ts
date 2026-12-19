import { asc, eq, inArray } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { accessTo, rowAccess, type RowKind } from "@/lib/access";
import { getUser, requireUser } from "@/lib/auth";
import { db, schema } from "@/lib/db";

export const WORKSPACE_COOKIE = "posty_workspace";

/** The workspaces the signed-in user can open. */
// Reason: oldest first, so adding a workspace never changes the fallback below
// and moves a browser with no cookie to another company.
export const listWorkspaces = cache(async () => {
  const user = await getUser();
  if (!user) return [];
  const mine = db
    .select({ id: schema.workspaceMembers.workspaceId })
    .from(schema.workspaceMembers)
    .where(eq(schema.workspaceMembers.userId, user.userId));
  return db
    .select()
    .from(schema.workspaces)
    .where(user.role === "owner" ? undefined : inArray(schema.workspaces.workspaceId, mine))
    .orderBy(asc(schema.workspaces.createdAt));
});

/**
 * The workspace this browser has open. The cookie only picks among the ones the
 * user can open. Anything that can run without a browser (MCP, the worker)
 * takes an explicit workspace id, so nothing in lib/ outside this file reads
 * the cookie.
 *
 * ponytail: per browser, not per tab. Two tabs follow whichever switched last.
 * Routes like /w/[id]/posts would fix that, at the cost of moving every page.
 */
export const activeWorkspaceId = cache(async (): Promise<string> => {
  const all = await listWorkspaces();
  if (!all.length) redirect("/no-access");
  const id = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  return (all.find((w) => w.workspaceId === id) ?? all[0]).workspaceId;
});

export async function requireWorkspace() {
  const user = await requireUser();
  const workspaceId = await activeWorkspaceId();
  const canPublish = (await accessTo(user, workspaceId))?.canPublish ?? false;
  return { user, workspaceId, canPublish };
}

/**
 * For every action that takes a row's id: the signed-in user and their access
 * to that row's workspace, or null when they have none or the row is gone.
 */
export async function requireRow(kind: RowKind, id: string) {
  const user = await requireUser();
  const access = await rowAccess(user, kind, id);
  return access && { user, ...access };
}
