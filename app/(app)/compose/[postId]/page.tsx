import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { ApproveButton } from "@/app/(app)/posts/ApproveButton";
import { Composer } from "@/components/composer/Composer";
import { FinishByHand } from "@/components/FinishByHand";
import { Card, Page } from "@/components/ui";
import { ACTIVITY, postHistory } from "@/lib/activity";
import { db, schema } from "@/lib/db";
import { safeMeta, type NetworkId } from "@/lib/networks/catalog";
import { repeatLabel } from "@/lib/repeat";
import { listWorkspaces, requireWorkspace } from "@/lib/workspaces";
import { composerData, mediaForIds } from "../data";

export const metadata: Metadata = { title: "Edit post" };

export default async function EditPostPage({ params }: PageProps<"/compose/[postId]">) {
  const { user, workspaceId, canPublish } = await requireWorkspace();
  const { postId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(postId)) notFound();
  const [post] = await db
    .select()
    .from(schema.posts)
    .where(eq(schema.posts.postId, postId));
  if (!post) notFound();
  // Reason: never edit a post from a different workspace than the header shows.
  // Reminders link here whichever one is open, so say where the post is.
  if (post.workspaceId !== workspaceId) {
    const home = (await listWorkspaces()).find((w) => w.workspaceId === post.workspaceId);
    if (!home) notFound();
    return (
      <Page title="Post">
        <Card>This post is in {home.name}. Switch to that workspace in the header to open it.</Card>
      </Page>
    );
  }
  const [rows, tags, data, history] = await Promise.all([
    db
      .select({ target: schema.postTargets, account: schema.socialAccounts })
      .from(schema.postTargets)
      .innerJoin(schema.socialAccounts, eq(schema.socialAccounts.socialAccountId, schema.postTargets.socialAccountId))
      .where(eq(schema.postTargets.postId, postId)),
    db.select().from(schema.postTags).where(eq(schema.postTags.postId, postId)),
    composerData(workspaceId, user.timezone, canPublish, postId),
    postHistory(postId),
  ]);

  const targets = rows.map((r) => r.target);
  const ids = [
    ...post.content.parts.flatMap((p) => p.mediaIds),
    ...targets.flatMap((t) => t.contentOverride?.parts.flatMap((p) => p.mediaIds) ?? []),
  ];
  const extra = await mediaForIds(ids, new Set(data.library.map((m) => m.mediaId)));
  const library = [...extra, ...data.library];
  const media = new Map(library.map((m) => [m.mediaId, m]));
  // Reason: a post can be live on one account and still waiting to be finished by hand on another.
  const readOnly =
    post.status === "published" || post.status === "partial" || targets.some((t) => t.status === "published");

  const when = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: user.timezone });

  return (
    <Page
      title={readOnly ? "Post" : post.status === "draft" ? "Edit draft" : "Edit post"}
    >
      {post.status === "pending_approval" && (
        <Card className="mb-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>
              <strong>Waiting for approval.</strong>{" "}
              {post.scheduledAt ? `Planned for ${when.format(post.scheduledAt)}.` : "It goes out as soon as it's approved."}
              {post.repeatRule && ` Approving it approves the repeats too: ${repeatLabel(post.repeatRule).toLowerCase()}.`}
            </p>
            {canPublish && (
              <ApproveButton postId={postId} updatedAt={post.updatedAt.toISOString()} goesNow={!post.scheduledAt} />
            )}
          </div>
        </Card>
      )}
      {rows
        .filter((r) => r.target.status === "todo")
        .map(({ target, account }) => {
          const part = (target.contentOverride ?? post.content).parts.at(0);
          return (
            <div key={target.postTargetId} className="mb-6">
              <FinishByHand
                postTargetId={target.postTargetId}
                network={account.network as NetworkId}
                accountName={account.name}
                meta={safeMeta(account.meta)}
                options={target.options}
                text={part?.text ?? ""}
                media={(part?.mediaIds ?? []).flatMap((id) => media.get(id) ?? [])}
              />
            </div>
          );
        })}
      <Composer
        {...data}
        library={library}
        initial={{
          postId,
          readOnly,
          parts: post.content.parts,
          targets: targets.map((t) => ({
            socialAccountId: t.socialAccountId,
            override: t.contentOverride,
            options: t.options,
          })),
          tagIds: tags.map((t) => t.tagId),
          scheduledAt: post.scheduledAt?.toISOString() ?? null,
          repeat: post.repeatRule,
        }}
      />
      {history.length > 0 && (
        <Card title="History" className="mt-6">
          <ul className="space-y-1 text-sm">
            {history.map((h) => (
              <li key={h.activityEventId}>
                <span className="font-semibold">{h.name ?? "Someone removed"}</span>{" "}
                {ACTIVITY[h.action as keyof typeof ACTIVITY] ?? h.action}
                {h.via && ` through MCP (${h.via})`}{" "}
                <span className="text-muted">{when.format(h.createdAt)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}
