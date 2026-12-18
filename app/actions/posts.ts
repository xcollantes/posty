"use server";

import { and, between, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { logActivity } from "@/lib/activity";
import { requireUser } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { importPosts } from "@/lib/import-posts";
import { markTargetPosted } from "@/lib/publisher";
import { approvePostAs, deletePostChecked, retryFailedTargets, savePostAs, type ActionResult, type SavePostInput } from "@/lib/posts";
import { activeWorkspaceId, requireRow, requireWorkspace } from "@/lib/workspaces";

export type { ActionResult, SavePostInput, TargetInput } from "@/lib/posts";

export async function savePost(input: SavePostInput): Promise<ActionResult> {
  const result = await savePostAs(await requireUser(), input);
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

/** Add a post for each row of a CSV file. */
export async function importPostsForm(
  _prev: { error?: string; ok?: string } | undefined,
  form: FormData,
): Promise<{ error?: string; ok?: string }> {
  const { user, workspaceId } = await requireWorkspace();
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) return { error: "Choose a CSV file" };
  let csv: string;
  try {
    csv = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    return { error: 'This file isn\'t UTF-8 text. In Excel, save it as "CSV UTF-8".' };
  }
  const { count, error } = await importPosts(user, workspaceId, csv, form.has("schedule"));
  revalidatePath("/", "layout");
  return error ? { error } : { ok: `Added ${count === 1 ? "1 post" : `${count} posts`}` };
}

export async function deletePost(postId: string) {
  const row = await requireRow("post", postId);
  if (!row) return;
  const { error } = await deletePostChecked(postId);
  if (!error) await logActivity({ workspaceId: row.workspaceId, userId: row.user.userId, action: "delete", postId });
  revalidatePath("/", "layout");
}

/** Let a post waiting for approval go out. */
export async function approvePost(postId: string, seenUpdatedAt: string): Promise<{ error?: string }> {
  const result = await approvePostAs(await requireUser(), postId, seenUpdatedAt);
  revalidatePath("/", "layout");
  return result;
}

/** Copy a post (any status) into a new draft. */
export async function duplicatePost(postId: string): Promise<string | null> {
  const access = await requireRow("post", postId);
  if (!access) return null;
  const { user } = access;
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.postId, postId));
  if (!post) return null;
  // Reason: an account moved since is another company's now, so the copy doesn't target it.
  const targets = await db
    .select()
    .from(schema.postTargets)
    .where(
      and(
        eq(schema.postTargets.postId, postId),
        inArray(
          schema.postTargets.socialAccountId,
          db
            .select({ id: schema.socialAccounts.socialAccountId })
            .from(schema.socialAccounts)
            .where(eq(schema.socialAccounts.workspaceId, post.workspaceId)),
        ),
      ),
    );
  const tags = await db.select().from(schema.postTags).where(eq(schema.postTags.postId, postId));
  const newId = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(schema.posts)
      .values({ workspaceId: post.workspaceId, content: post.content, status: "draft", createdBy: user.userId })
      .returning({ postId: schema.posts.postId });
    if (targets.length) {
      await tx.insert(schema.postTargets).values(
        targets.map((t) => ({
          postId: row.postId,
          socialAccountId: t.socialAccountId,
          contentOverride: t.contentOverride,
          options: t.options,
        })),
      );
    }
    if (tags.length) await tx.insert(schema.postTags).values(tags.map((t) => ({ postId: row.postId, tagId: t.tagId })));
    return row.postId;
  });
  revalidatePath("/", "layout");
  return newId;
}

/** Re-queue failed targets now. Published targets are left alone. */
export async function retryPost(postId: string) {
  const row = await requireRow("post", postId);
  if (!row?.canPublish) return;
  const { error } = await retryFailedTargets(postId);
  if (!error) await logActivity({ workspaceId: row.workspaceId, userId: row.user.userId, action: "retry", postId });
  revalidatePath("/", "layout");
}

/** Record a post you've finished on the network by hand. */
export async function markPosted(postTargetId: string) {
  await requireUser();
  const [target] = await db
    .select({ postId: schema.postTargets.postId })
    .from(schema.postTargets)
    .where(eq(schema.postTargets.postTargetId, postTargetId));
  if (!target || !(await requireRow("post", target.postId))) return;
  await markTargetPosted(postTargetId);
  revalidatePath("/", "layout");
}

export async function reschedulePost(postId: string, iso: string): Promise<{ ok: boolean; error?: string }> {
  const access = await requireRow("post", postId);
  if (!access) return { ok: false, error: "Post not found" };
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return { ok: false, error: "Invalid date" };
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.postId, postId));
  if (!post || !["draft", "pending_approval", "scheduled"].includes(post.status)) {
    return { ok: false, error: "Only drafts and scheduled posts can be moved" };
  }
  // Reason: moving it to the past sends it now, which was never approved.
  if (post.status === "scheduled" && !access.canPublish) {
    return { ok: false, error: "This post is approved, so only someone who can publish can move it. Edit it to send it for approval again." };
  }
  const busy = await db
    .select({ id: schema.postTargets.postTargetId })
    .from(schema.postTargets)
    .where(and(eq(schema.postTargets.postId, postId), eq(schema.postTargets.status, "publishing")));
  if (busy.length) return { ok: false, error: "This post is publishing right now" };
  // Reason: the status is checked again here, so an approval that lands in
  // between can't let a writer move a post that's now approved.
  const moved = await db
    .update(schema.posts)
    .set({ scheduledAt: at, updatedAt: new Date() })
    .where(and(eq(schema.posts.postId, postId), eq(schema.posts.status, post.status)))
    .returning({ postId: schema.posts.postId });
  if (!moved.length) return { ok: false, error: "This post just changed. Reload and try again." };
  // Reason: a post waiting to be finished by hand needs its reminder at the new time.
  await db
    .update(schema.postTargets)
    .set({ status: "pending" })
    .where(and(eq(schema.postTargets.postId, postId), eq(schema.postTargets.status, "todo")));
  await logActivity({ workspaceId: post.workspaceId, userId: access.user.userId, action: "reschedule", postId });
  revalidatePath("/", "layout");
  return { ok: true };
}

export type CalendarEvent = {
  id: string;
  title: string;
  start: string;
  status: string;
  /** Color of the post's first tag, if any. */
  tagColor: string | null;
  networks: string[];
};

export async function calendarEvents(startIso: string, endIso: string): Promise<CalendarEvent[]> {
  await requireUser();
  const workspaceId = await activeWorkspaceId();
  const rows = await db
    .select({
      postId: schema.posts.postId,
      status: schema.posts.status,
      scheduledAt: schema.posts.scheduledAt,
      content: schema.posts.content,
      networks: sql<string[]>`coalesce(array_agg(distinct ${schema.socialAccounts.network}) filter (where ${schema.socialAccounts.network} is not null), '{}')`,
      tagColor: sql<string | null>`min(${schema.tags.color})`,
    })
    .from(schema.posts)
    .leftJoin(schema.postTargets, eq(schema.postTargets.postId, schema.posts.postId))
    .leftJoin(schema.socialAccounts, eq(schema.socialAccounts.socialAccountId, schema.postTargets.socialAccountId))
    .leftJoin(schema.postTags, eq(schema.postTags.postId, schema.posts.postId))
    .leftJoin(schema.tags, eq(schema.tags.tagId, schema.postTags.tagId))
    .where(and(eq(schema.posts.workspaceId, workspaceId), between(schema.posts.scheduledAt, new Date(startIso), new Date(endIso))))
    .groupBy(schema.posts.postId);
  return rows.map((r) => ({
    id: r.postId,
    title: r.content.parts[0]?.text.slice(0, 80) || "(media only)",
    start: r.scheduledAt!.toISOString(),
    status: r.status,
    tagColor: r.tagColor,
    networks: r.networks,
  }));
}
