import { and, eq, gte, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { markReconnect, toAccount, withFreshToken } from "@/lib/accounts";
import { db, schema } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { loadMedia } from "@/lib/media";
import { getNetwork } from "@/lib/networks";
import { NetworkError } from "@/lib/networks/http";
import type { PublishResult } from "@/lib/networks/types";
import { notify } from "@/lib/notify";
import { logActivity } from "@/lib/activity";
import { validateTargets } from "@/lib/posts";
import { nextRepeat } from "@/lib/repeat";

const MAX_ATTEMPTS = 3;
const STUCK_MINUTES = 15;
// Posts overdue by more than this (worker was down) are failed, not sent late.
const MISSED_MINUTES = 60;

export const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

/** Atomically claim due targets. SKIP LOCKED lets several workers share the table. */
export async function claimDue(limit = 5): Promise<string[]> {
  const rows = await db.execute<{ post_target_id: string }>(sql`
    update post_targets set status = 'publishing', locked_at = now()
    where post_target_id in (
      select t.post_target_id from post_targets t
      join posts p on p.post_id = t.post_id
      where p.status = 'scheduled' and t.status = 'pending'
        and p.scheduled_at <= now()
        and (t.next_attempt_at is null or t.next_attempt_at <= now())
      order by p.scheduled_at
      limit ${limit}
      for update of t skip locked
    )
    returning post_target_id`);
  return rows.map((r) => r.post_target_id);
}

/** Recompute a post's status from its targets once none are in flight. */
export async function rollupPost(postId: string) {
  const targets = await db
    .select({ status: schema.postTargets.status })
    .from(schema.postTargets)
    .where(eq(schema.postTargets.postId, postId));
  if (!targets.length || targets.some((t) => t.status === "pending" || t.status === "publishing")) return;
  // Reason: it hasn't gone out until you've finished it by hand. A failure
  // elsewhere still shows, so it can be retried without waiting for that.
  if (targets.some((t) => t.status === "todo") && !targets.some((t) => t.status === "failed")) return;
  const ok = targets.filter((t) => t.status === "published").length;
  const status = ok === targets.length ? "published" : ok === 0 ? "failed" : "partial";
  await db.update(schema.posts).set({ status, updatedAt: new Date() }).where(eq(schema.posts.postId, postId));
}

/** You've finished a waiting post on the network yourself. */
export async function markTargetPosted(postTargetId: string) {
  const [row] = await db
    .update(schema.postTargets)
    .set({ status: "published", publishedAt: new Date() })
    .where(and(eq(schema.postTargets.postTargetId, postTargetId), eq(schema.postTargets.status, "todo")))
    .returning({ postId: schema.postTargets.postId });
  if (row) await rollupPost(row.postId);
}

/** Publish one claimed target. Never throws. */
export async function publishTarget(postTargetId: string): Promise<void> {
  const [row] = await db
    .select()
    .from(schema.postTargets)
    .innerJoin(schema.posts, eq(schema.posts.postId, schema.postTargets.postId))
    .innerJoin(schema.socialAccounts, eq(schema.socialAccounts.socialAccountId, schema.postTargets.socialAccountId))
    .where(eq(schema.postTargets.postTargetId, postTargetId));
  if (!row) return;
  const target = row.post_targets;
  const account = row.social_accounts;
  const network = getNetwork(account.network);
  const content = target.contentOverride ?? row.posts.content;
  const options = target.options;
  // Networks without threads only get the first part.
  const parts = network.info.threads ? content.parts : content.parts.slice(0, 1);
  const label = `${network.info.label} ${account.name} (target ${postTargetId.slice(0, 8)})`;

  let first: PublishResult | null = null;
  let last: PublishResult | null = null;
  const notes: string[] = [];
  try {
    if (!account.isActive) throw new NetworkError("Account is disabled");
    // Reason: before the token is read, so a lapsed login can't stop a reminder.
    if (network.info.byHand) {
      await db
        .update(schema.postTargets)
        .set({ status: "todo", error: null, lockedAt: null })
        .where(eq(schema.postTargets.postTargetId, postTargetId));
      await rollupPost(target.postId);
      log(`${label}: waiting to be finished by hand`);
      const title = options.title ? `"${options.title}"` : "a post";
      await notify(
        `Posty: time to post ${title} to ${network.info.label} (${account.name}). ` +
          `Finish it at ${appUrl()}/compose/${target.postId}`,
      );
      return;
    }
    const acct = await withFreshToken(account.socialAccountId);
    for (const [i, part] of parts.entries()) {
      const media = await loadMedia(part.mediaIds);
      // Reason: loadMedia skips missing files, and this would post without them.
      if (media.length !== part.mediaIds.length) throw new NetworkError("An attached file no longer exists");
      const result: PublishResult = await network.publish(
        acct,
        { text: part.text, media },
        {
          idempotencyKey: `${postTargetId}-${i}`,
          options,
          replyTo: first && last ? { root: first, parent: last } : undefined,
          log: (m) => log(`${label}: ${m}`),
        },
      );
      if (!first) {
        first = result;
        // Record the live post right away so a crash later can't hide it.
        await db
          .update(schema.postTargets)
          .set({ providerPostId: result.id, url: result.url })
          .where(eq(schema.postTargets.postTargetId, postTargetId));
      }
      last = result;
      if (result.note) notes.push(result.note);
    }

    const comment = options.firstComment?.trim();
    if (comment && first && last) {
      try {
        if (network.firstComment) await network.firstComment(acct, first, comment);
        else if (network.info.threads) {
          await network.publish(acct, { text: comment, media: [] }, {
            idempotencyKey: `${postTargetId}-comment`,
            // Reason: the comment must reach no one the post doesn't, e.g. on
            // a followers-only Mastodon post or an X post for subscribers.
            options,
            replyTo: { root: first, parent: last },
            log: (m) => log(`${label}: ${m}`),
          });
        }
      } catch (err) {
        notes.push(`Published, but the first comment failed: ${(err as Error).message}`);
      }
    }
    await db
      .update(schema.postTargets)
      .set({ status: "published", publishedAt: new Date(), error: notes.join(" ") || null, lockedAt: null })
      .where(eq(schema.postTargets.postTargetId, postTargetId));
    log(`${label}: published ${first?.url ?? ""}`);
  } catch (err) {
    const e = err instanceof NetworkError ? err : new NetworkError((err as Error).message);
    const attempts = target.attemptCount + 1;
    // Only retry when nothing went live: a half-posted thread is never re-run.
    const retry = e.retryable && !first && attempts < MAX_ATTEMPTS;
    if (e.reconnect) await markReconnect(account.socialAccountId);
    await db
      .update(schema.postTargets)
      .set({
        status: retry ? "pending" : "failed",
        attemptCount: attempts,
        nextAttemptAt: retry ? new Date(Date.now() + 2 ** attempts * 60_000) : null,
        error: first ? `Partly published (${first.url}), then failed: ${e.message}` : e.message,
        lockedAt: null,
      })
      .where(eq(schema.postTargets.postTargetId, postTargetId));
    log(`${label}: ${retry ? "will retry" : "failed"}: ${e.message}`);
    if (!retry) await notify(`Posty: post to ${network.info.label} (${account.name}) failed: ${e.message}`);
  }
  await rollupPost(target.postId);
}

/** Targets stuck in `publishing` (worker crashed) fail instead of re-posting. */
export async function failStuck() {
  const rows = await db.execute<{ post_id: string }>(sql`
    update post_targets set status = 'failed', locked_at = null,
      error = 'Interrupted while publishing. Check the network before retrying.'
    where status = 'publishing' and locked_at < now() - make_interval(mins => ${STUCK_MINUTES})
    returning post_id`);
  for (const r of new Set(rows.map((r) => r.post_id))) await rollupPost(r);
}

/**
 * Never-attempted targets whose slot passed while the worker was down fail
 * instead of posting late. A post saved with a past time (e.g. re-scheduling
 * a missed post without changing its time) has a recent updated_at, so it
 * still goes out right away.
 */
export async function failMissed() {
  const rows = await db.execute<{ post_id: string }>(sql`
    update post_targets t set status = 'failed',
      error = 'Missed its scheduled time while the worker was down. Use Retry, or edit the post to pick a new time.'
    from posts p
    where p.post_id = t.post_id and p.status = 'scheduled' and t.status = 'pending'
      and t.next_attempt_at is null
      and greatest(p.scheduled_at, p.updated_at) < now() - make_interval(mins => ${MISSED_MINUTES})
    returning t.post_id`);
  const postIds = new Set(rows.map((r) => r.post_id));
  for (const id of postIds) await rollupPost(id);
  if (postIds.size) await notify(`Posty: ${postIds.size} scheduled post(s) missed their time while the worker was down`);
}

/**
 * Add the next copy of each repeating post that's due, and move the rule onto
 * it. Only the latest copy has the rule, so a retry can't start a second chain
 * and deleting that copy stops it. It doesn't wait to see how the post did: one
 * failure shouldn't end a series.
 */
export async function addRepeats() {
  const { posts, postTargets, postTags, socialAccounts } = schema;
  for (;;) {
    const result = await db.transaction(async (tx) => {
      const [post] = await tx
        .select()
        .from(posts)
        .where(
          and(
            isNotNull(posts.repeatRule),
            inArray(posts.status, ["scheduled", "published", "partial", "failed"]),
            lte(posts.scheduledAt, sql`now()`),
          ),
        )
        .limit(1)
        .for("update", { skipLocked: true });
      if (!post) return null;
      await tx.update(posts).set({ repeatRule: null }).where(eq(posts.postId, post.postId));
      const next = nextRepeat(post.scheduledAt!, post.repeatRule!);
      if (!next) return {};
      // Reason: an account moved since is another company's now.
      const targets = (
        await tx
          .select({ target: postTargets })
          .from(postTargets)
          .innerJoin(socialAccounts, eq(socialAccounts.socialAccountId, postTargets.socialAccountId))
          .where(and(eq(postTargets.postId, post.postId), eq(socialAccounts.workspaceId, post.workspaceId)))
      ).map(({ target: t }) => ({ socialAccountId: t.socialAccountId, override: t.contentOverride ?? null, options: t.options }));
      const problems = targets.length
        ? await validateTargets(targets, post.content.parts, next.at)
        : ["Its accounts are gone"];
      const [copy] = await tx
        .insert(posts)
        .values({
          workspaceId: post.workspaceId,
          content: post.content,
          createdBy: post.createdBy,
          status: problems.length ? "draft" : "scheduled",
          scheduledAt: next.at,
          repeatRule: next.rule,
        })
        .returning({ postId: posts.postId });
      if (targets.length) {
        await tx.insert(postTargets).values(
          targets.map(({ override, ...t }) => ({ ...t, postId: copy.postId, contentOverride: override })),
        );
      }
      const tags = await tx.select({ tagId: postTags.tagId }).from(postTags).where(eq(postTags.postId, post.postId));
      if (tags.length) await tx.insert(postTags).values(tags.map((t) => ({ ...t, postId: copy.postId })));
      await logActivity({ workspaceId: post.workspaceId, userId: post.createdBy, action: "repeat", postId: copy.postId }, tx);
      return { postId: copy.postId, problems };
    });
    if (!result) return;
    if (result.problems?.length) {
      await notify(
        `Posty: a repeating post can't be scheduled again, so it's a draft: ${result.problems.join(" ")} ` +
          `Fix it at ${appUrl()}/compose/${result.postId}`,
      );
    }
  }
}

const DAY = 86_400_000;

/**
 * Keep long-lived tokens alive without waiting for a post:
 * Threads extends before day 60, Pinterest before day 30, and rotating
 * refresh tokens (X, TikTok) are exercised monthly.
 */
export async function refreshSweep() {
  const rows = await db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.isActive, true));
  for (const row of rows) {
    const network = getNetwork(row.network);
    if (!network.refresh || row.needsReconnect) continue;
    // Reason: one account that can't decrypt must not stop the sweep.
    try {
      const acct = await toAccount(row);
      const now = Date.now();
      const due = network.shouldRefresh
        ? network.shouldRefresh(acct)
        : (acct.expiresAt !== null &&
            acct.expiresAt.getTime() - acct.tokenIssuedAt.getTime() > 2 * DAY &&
            acct.expiresAt.getTime() - now < 7 * DAY) ||
          now - acct.tokenIssuedAt.getTime() > 30 * DAY;
      if (!due) continue;
      await withFreshToken(row.socialAccountId, true);
      log(`refreshed token for ${network.info.label} ${row.name}`);
    } catch (e) {
      log(`token refresh failed for ${network.info.label} ${row.name}: ${(e as Error).message}`);
    }
  }
}

/** Daily metrics for posts published in the last 30 days. X reads are billed, so opt-in. */
export async function metricsSweep() {
  const since = new Date(Date.now() - 30 * DAY);
  const rows = await db
    .select()
    .from(schema.postTargets)
    .innerJoin(schema.socialAccounts, eq(schema.socialAccounts.socialAccountId, schema.postTargets.socialAccountId))
    .where(
      and(
        eq(schema.postTargets.status, "published"),
        isNotNull(schema.postTargets.providerPostId),
        gte(schema.postTargets.publishedAt, since),
      ),
    );
  for (const { post_targets: t, social_accounts: a } of rows) {
    const network = getNetwork(a.network);
    if (!network.metrics || a.needsReconnect) continue;
    if (a.network === "x" && process.env.X_METRICS !== "1") continue;
    try {
      const acct = await withFreshToken(a.socialAccountId);
      const m = await network.metrics(acct, t.providerPostId!);
      await db.insert(schema.postMetrics).values({ postTargetId: t.postTargetId, ...m });
    } catch (e) {
      log(`metrics failed for ${network.info.label} ${t.postTargetId}: ${(e as Error).message}`);
    }
  }
}
