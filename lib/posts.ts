import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { accessTo } from "@/lib/access";
import { logActivity } from "@/lib/activity";
import type { Actor, CurrentUser } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import type { PostContent, PostPart, RepeatRule } from "@/lib/db/schema";
import { appUrl } from "@/lib/env";
import { loadMedia, unknownMedia } from "@/lib/media";
import { NETWORKS, validatePart, type NetworkId } from "@/lib/networks/catalog";
import { notify } from "@/lib/notify";
import { nextFreeSlot } from "@/lib/queue";
import { REPEATS } from "@/lib/repeat";

export type TargetInput = {
  socialAccountId: string;
  override: PostContent | null;
  options: Record<string, string>;
};

export type SavePostInput = {
  workspaceId: string;
  postId?: string;
  parts: PostPart[];
  targets: TargetInput[];
  tagIds: string[];
  mode: "draft" | "schedule" | "queue" | "now";
  scheduledAt?: string | null;
  /** Ask for approval even when the user could publish it themselves. */
  submit?: boolean;
  /** Leave out to keep what the post has; null stops it repeating. */
  repeat?: { every: RepeatRule["every"]; until?: string | null } | null;
};

export type PostStatus = "draft" | "pending_approval" | "scheduled";
export type ActionResult =
  | { ok: true; postId: string; status: PostStatus; scheduledAt: string | null }
  | { ok: false; error: string };

const cleanParts = (parts: PostPart[]): PostPart[] =>
  parts
    .map((p) => ({ text: String(p.text ?? ""), mediaIds: (p.mediaIds ?? []).map(String).slice(0, 35) }))
    .filter((p, i) => i === 0 || p.text.trim() || p.mediaIds.length);

/** Problems with a post's targets. `at` is when it goes out (default: now). */
export async function validateTargets(targets: TargetInput[], parts: PostPart[], at?: Date | null): Promise<string[]> {
  const ids = targets.map((t) => t.socialAccountId);
  const accounts = ids.length
    ? await db.select().from(schema.socialAccounts).where(inArray(schema.socialAccounts.socialAccountId, ids))
    : [];
  const byId = new Map(accounts.map((a) => [a.socialAccountId, a]));
  const errors: string[] = [];
  for (const t of targets) {
    const acct = byId.get(t.socialAccountId);
    if (!acct) {
      errors.push("A selected account no longer exists");
      continue;
    }
    const network = acct.network as NetworkId;
    const content = t.override ? cleanParts(t.override.parts) : parts;
    const used = NETWORKS[network].threads ? content : content.slice(0, 1);
    for (const [i, part] of used.entries()) {
      const media = await loadMedia(part.mediaIds);
      const when = { first: i === 0, at: at?.getTime() };
      errors.push(...validatePart(network, { text: part.text, media }, t.options ?? {}, acct.meta, when));
    }
  }
  return [...new Set(errors)];
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Next queue slot no other post holds. `postId` is the post being moved, if any. */
export async function nextQueueSlot(
  workspaceId: string,
  timezone: string,
  postId?: string,
  conn: typeof db | Tx = db,
): Promise<Date | null> {
  const slots = await conn.select().from(schema.queueSlots).where(eq(schema.queueSlots.workspaceId, workspaceId));
  const taken = await conn
    .select({ at: schema.posts.scheduledAt })
    .from(schema.posts)
    .where(
      and(
        eq(schema.posts.workspaceId, workspaceId),
        isNotNull(schema.posts.scheduledAt),
        ne(schema.posts.status, "draft"),
        postId ? ne(schema.posts.postId, postId) : undefined,
      ),
    );
  return nextFreeSlot(slots, taken.map((r) => r.at!), timezone);
}

async function resolveSchedule(
  input: SavePostInput,
  status: PostStatus,
  timezone: string,
  postId: string | undefined,
  tx: Tx,
): Promise<Date | null> {
  // No time means "as soon as it's approved".
  if (input.mode === "now") return status === "pending_approval" ? null : new Date();
  if (input.mode === "draft") return input.scheduledAt ? new Date(input.scheduledAt) : null;
  if (input.mode === "schedule") {
    const at = input.scheduledAt ? new Date(input.scheduledAt) : null;
    if (!at || Number.isNaN(at.getTime())) throw new Error("Pick a date and time");
    return at;
  }
  // Reason: otherwise posts queued at the same moment all see the same free slot.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('posty:queue'))`);
  const at = await nextQueueSlot(input.workspaceId, timezone, postId, tx);
  if (at) return at;
  const slots = await tx.select().from(schema.queueSlots).where(eq(schema.queueSlots.workspaceId, input.workspaceId));
  throw new Error(
    slots.length ? "No free queue slot in the next 12 weeks" : "Your queue has no time slots yet: add some on the Queue page",
  );
}

/**
 * Lock a post's targets, so claimDue (SKIP LOCKED) can't take them while the
 * post changes. Throws if the worker already has one.
 */
async function lockTargets(tx: Tx, postId: string) {
  const targets = await tx
    .select({ status: schema.postTargets.status, providerPostId: schema.postTargets.providerPostId })
    .from(schema.postTargets)
    .where(eq(schema.postTargets.postId, postId))
    .for("update");
  if (targets.some((t) => t.status === "publishing")) throw new Error("This post is publishing right now");
  return targets;
}

/** Why these accounts and tags can't go on a post in this workspace, or null. */
async function workspaceProblem(workspaceId: string, accountIds: string[], tagIds: string[]): Promise<string | null> {
  const accounts = accountIds.length
    ? await db
        .select({ id: schema.socialAccounts.socialAccountId })
        .from(schema.socialAccounts)
        .where(and(inArray(schema.socialAccounts.socialAccountId, accountIds), eq(schema.socialAccounts.workspaceId, workspaceId)))
    : [];
  if (accounts.length !== accountIds.length) return "A selected account is in another workspace or no longer exists";
  const tags = tagIds.length
    ? await db
        .select({ id: schema.tags.tagId })
        .from(schema.tags)
        .where(and(inArray(schema.tags.tagId, tagIds), eq(schema.tags.workspaceId, workspaceId)))
    : [];
  return tags.length === tagIds.length ? null : "A selected tag is in another workspace or no longer exists";
}

/**
 * Create or update a post on behalf of an already-authenticated user.
 * Kept out of the "use server" actions file: every export there is a
 * public endpoint, and this one trusts its `user` argument.
 */
export async function savePostAs(user: Actor, input: SavePostInput): Promise<ActionResult> {
  try {
    const access = await accessTo(user, input.workspaceId);
    if (!access) return { ok: false, error: "You don't have access to this workspace" };
    const parts = cleanParts(input.parts ?? []);
    if (!parts.length) return { ok: false, error: "Write something first" };
    const targets = (input.targets ?? []).filter((t, i, all) =>
      all.findIndex((o) => o.socialAccountId === t.socialAccountId) === i,
    );
    // Reason: publishing skips ids it can't find, so a bad one would post without its file.
    const mediaIds = [...new Set([...parts, ...targets.flatMap((t) => t.override?.parts ?? [])].flatMap((p) => p.mediaIds))];
    const missing = await unknownMedia(mediaIds, input.workspaceId);
    if (missing.length) return { ok: false, error: `Unknown media: ${missing.join(", ")}` };
    // Reason: checked for drafts too, or a draft could later publish to another company.
    const tagIds = [...new Set(input.tagIds ?? [])];
    const problem = await workspaceProblem(input.workspaceId, targets.map((t) => t.socialAccountId), tagIds);
    if (problem) return { ok: false, error: problem };
    if (input.mode !== "draft") {
      if (!targets.length) return { ok: false, error: "Choose at least one account" };
      const at =
        input.mode === "queue"
          ? await nextQueueSlot(input.workspaceId, user.timezone, input.postId)
          : input.mode === "schedule" && input.scheduledAt
            ? new Date(input.scheduledAt)
            : null;
      const errors = await validateTargets(targets, parts, at);
      if (errors.length) return { ok: false, error: errors.join("\n") };
    }

    if (input.repeat && (!(input.repeat.every in REPEATS) || (input.repeat.until && !/^\d{4}-\d\d-\d\d$/.test(input.repeat.until)))) {
      return { ok: false, error: "Choose how often to repeat, and until which date" };
    }
    let repeatRule: RepeatRule | null | undefined = input.repeat && {
      every: input.repeat.every,
      until: input.repeat.until || null,
      timezone: user.timezone,
    };

    if (input.postId) {
      const [existing] = await db.select().from(schema.posts).where(eq(schema.posts.postId, input.postId));
      if (!existing) return { ok: false, error: "Post not found" };
      if (existing.workspaceId !== input.workspaceId) return { ok: false, error: "This post is in another workspace" };
      if (existing.status === "published" || existing.status === "partial") {
        return { ok: false, error: "This post already went out. Duplicate it to post again." };
      }
      // Reason: an edit shouldn't move a monthly post off its day, or to the editor's timezone.
      const old = existing.repeatRule;
      if (repeatRule && old) {
        repeatRule = { ...repeatRule, timezone: old.timezone, ...(old.every === repeatRule.every && old.day ? { day: old.day } : {}) };
      }
    }

    const status: PostStatus =
      input.mode === "draft" ? "draft" : access.canPublish && !input.submit ? "scheduled" : "pending_approval";
    const content: PostContent = { parts };

    const saved = await db.transaction(async (tx) => {
      let id = input.postId;
      if (id) {
        // Reason: saving re-creates every target, which would publish live ones again.
        const current = await lockTargets(tx, id);
        if (current.some((t) => t.status === "published" || t.providerPostId)) {
          throw new Error("Part of this post already went out. Duplicate it to post again.");
        }
      }
      const scheduledAt = await resolveSchedule(input, status, user.timezone, id, tx);
      if (id) {
        await tx
          .update(schema.posts)
          .set({ content, status, scheduledAt, repeatRule, updatedAt: new Date() })
          .where(eq(schema.posts.postId, id));
        await tx.delete(schema.postTargets).where(eq(schema.postTargets.postId, id));
        await tx.delete(schema.postTags).where(eq(schema.postTags.postId, id));
      } else {
        const [row] = await tx
          .insert(schema.posts)
          .values({ workspaceId: input.workspaceId, content, status, scheduledAt, repeatRule, createdBy: user.userId })
          .returning({ postId: schema.posts.postId });
        id = row.postId;
      }
      if (targets.length) {
        await tx.insert(schema.postTargets).values(
          targets.map((t) => ({
            postId: id!,
            socialAccountId: t.socialAccountId,
            contentOverride: t.override ? { parts: cleanParts(t.override.parts) } : null,
            options: Object.fromEntries(
              Object.entries(t.options ?? {}).map(([k, v]) => [k, String(v)]),
            ),
          })),
        );
      }
      if (tagIds.length) {
        await tx.insert(schema.postTags).values(tagIds.map((tagId) => ({ postId: id!, tagId })));
      }
      const action = status === "draft" ? "draft" : status === "scheduled" ? "schedule" : "submit";
      await logActivity({ workspaceId: input.workspaceId, userId: user.userId, via: user.via, action, postId: id }, tx);
      return { postId: id, scheduledAt: scheduledAt?.toISOString() ?? null };
    });
    if (status === "pending_approval") {
      // Not awaited: a slow webhook shouldn't hold up the save. It never throws.
      void notify(`Posty: ${user.name || user.email} sent a post for approval. Check it at ${appUrl()}/compose/${saved.postId}`);
    }
    return { ok: true, status, ...saved };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * Let a post waiting for approval go out. `seenUpdatedAt` is the version the
 * approver looked at: an edit made since then has to be looked at again.
 */
export async function approvePostAs(user: CurrentUser, postId: string, seenUpdatedAt: string): Promise<{ error?: string }> {
  const post = await loadPost(postId);
  const access = post && (await accessTo(user, post.workspaceId));
  if (!access) return { error: "Post not found" };
  if (!access.canPublish) return { error: "You can't approve posts in this workspace" };
  if (post.status !== "pending_approval") return { error: "This post isn't waiting for approval any more" };
  const at = post.scheduledAt ? new Date(post.scheduledAt) : null;
  if (at && at.getTime() <= Date.now()) return { error: "Its time has passed. Edit the post to pick a new one." };
  // Reason: an account may have changed, or its token died, since it was written.
  const errors = await validateTargets(post.targets, post.parts, at);
  if (!post.targets.length) errors.push("Its accounts are gone. Edit the post to choose others.");
  if (errors.length) return { error: errors.join("\n") };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(schema.posts).where(eq(schema.posts.postId, postId)).for("update");
    if (row?.status !== "pending_approval" || row.updatedAt.toISOString() !== seenUpdatedAt) {
      return { error: "This post changed since you opened it. Reload and check it again." };
    }
    await tx
      .update(schema.posts)
      .set({ status: "scheduled", scheduledAt: row.scheduledAt ?? sql`now()`, updatedAt: new Date() })
      .where(eq(schema.posts.postId, postId));
    await logActivity({ workspaceId: row.workspaceId, userId: user.userId, action: "approve", postId }, tx);
    return {};
  });
}

/** A post in the shape savePostAs takes, for saving it again with changes. */
export async function loadPost(postId: string) {
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.postId, postId));
  if (!post) return null;
  const [targets, tags] = await Promise.all([
    db.select().from(schema.postTargets).where(eq(schema.postTargets.postId, postId)),
    db.select().from(schema.postTags).where(eq(schema.postTags.postId, postId)),
  ]);
  return {
    workspaceId: post.workspaceId,
    status: post.status,
    scheduledAt: post.scheduledAt?.toISOString() ?? null,
    parts: post.content.parts,
    targets: targets.map(
      (t): TargetInput => ({ socialAccountId: t.socialAccountId, override: t.contentOverride ?? null, options: t.options }),
    ),
    tagIds: tags.map((t) => t.tagId),
  };
}

/** Delete a post's record. What's already live on a network stays there. */
export async function deletePostChecked(postId: string): Promise<{ error?: string }> {
  try {
    const deleted = await db.transaction(async (tx) => {
      // Reason: a post deleted mid-publish goes live with no record of it here.
      await lockTargets(tx, postId);
      return tx.delete(schema.posts).where(eq(schema.posts.postId, postId)).returning({ postId: schema.posts.postId });
    });
    return deleted.length ? {} : { error: "Post not found" };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/** Re-queue failed targets now. Published targets are left alone. */
export async function retryFailedTargets(postId: string): Promise<{ error?: string }> {
  const [post] = await db
    .select({ status: schema.posts.status, workspaceId: schema.posts.workspaceId })
    .from(schema.posts)
    .where(eq(schema.posts.postId, postId));
  // Reason: this sets the post to go out now, which on a draft would publish it.
  if (post?.status !== "failed" && post?.status !== "partial") return { error: "Only failed posts can be retried" };
  // Reason: an account moved since is another company's now, so it stays failed.
  const requeued = await db
    .update(schema.postTargets)
    .set({ status: "pending", attemptCount: 0, nextAttemptAt: null, error: null })
    .where(
      and(
        eq(schema.postTargets.postId, postId),
        eq(schema.postTargets.status, "failed"),
        inArray(
          schema.postTargets.socialAccountId,
          db
            .select({ id: schema.socialAccounts.socialAccountId })
            .from(schema.socialAccounts)
            .where(eq(schema.socialAccounts.workspaceId, post.workspaceId)),
        ),
      ),
    )
    .returning({ id: schema.postTargets.postTargetId });
  if (!requeued.length) return { error: "The accounts that failed are in another workspace now" };
  // Reason: claimDue compares with the DB clock, so a host clock running ahead
  // would make the retry wait.
  await db
    .update(schema.posts)
    .set({ status: "scheduled", scheduledAt: sql`now()`, updatedAt: new Date() })
    .where(eq(schema.posts.postId, postId));
  return {};
}

/** Tag ids for these names, creating any that don't exist yet. */
export async function tagIdsFor(names: string[], workspaceId: string): Promise<string[]> {
  const clean = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (!clean.length) return [];
  await db.insert(schema.tags).values(clean.map((name) => ({ workspaceId, name }))).onConflictDoNothing();
  const rows = await db
    .select({ tagId: schema.tags.tagId })
    .from(schema.tags)
    .where(and(eq(schema.tags.workspaceId, workspaceId), inArray(schema.tags.name, clean)));
  return rows.map((r) => r.tagId);
}
