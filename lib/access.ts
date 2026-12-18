/**
 * Who can do what, per workspace. Owners can do everything everywhere; members
 * only reach the workspaces they're added to. No next/* imports, so MCP can use
 * it too.
 */
import { and, eq } from "drizzle-orm";
import type { CurrentUser } from "@/lib/auth";
import { db, schema } from "@/lib/db";

type Who = Pick<CurrentUser, "userId" | "role">;
/** Without `canPublish`, posts go to an approver instead of out. */
export type Access = { canPublish: boolean };

export async function accessTo(user: Who, workspaceId: string): Promise<Access | null> {
  if (user.role === "owner") return { canPublish: true };
  const [row] = await db
    .select({ canPublish: schema.workspaceMembers.canPublish })
    .from(schema.workspaceMembers)
    .where(and(eq(schema.workspaceMembers.userId, user.userId), eq(schema.workspaceMembers.workspaceId, workspaceId)));
  return row ?? null;
}

const ROWS = {
  post: [schema.posts, schema.posts.postId],
  media: [schema.media, schema.media.mediaId],
  snippet: [schema.snippets, schema.snippets.snippetId],
  tag: [schema.tags, schema.tags.tagId],
  queueSlot: [schema.queueSlots, schema.queueSlots.queueSlotId],
  idea: [schema.ideas, schema.ideas.ideaId],
  ideaGroup: [schema.ideaGroups, schema.ideaGroups.ideaGroupId],
} as const;
export type RowKind = keyof typeof ROWS;

/** The user's access to the workspace a row is in. Null if there's no such row or no access. */
export async function rowAccess(user: Who, kind: RowKind, id: string): Promise<(Access & { workspaceId: string }) | null> {
  const [table, key] = ROWS[kind];
  const [row] = await db.select({ workspaceId: table.workspaceId }).from(table).where(eq(key, id));
  const access = row && (await accessTo(user, row.workspaceId));
  return access ? { ...access, workspaceId: row.workspaceId } : null;
}
