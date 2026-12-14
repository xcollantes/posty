import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { Composer } from "@/components/composer/Composer";
import { FinishByHand } from "@/components/FinishByHand";
import { Card, Page } from "@/components/ui";
import { db, schema } from "@/lib/db";
import { safeMeta, type NetworkId } from "@/lib/networks/catalog";
import { listWorkspaces, requireWorkspace } from "@/lib/workspaces";
import { composerData, mediaForIds } from "../data";

export const metadata: Metadata = { title: "Edit post" };

export default async function EditPostPage({ params }: PageProps<"/compose/[postId]">) {
  const { user, workspaceId } = await requireWorkspace();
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
    return (
      <Page title="Post">
        <Card>This post is in {home?.name ?? "another workspace"}. Switch to that workspace in the header to open it.</Card>
      </Page>
    );
  }
  const [rows, tags, data] = await Promise.all([
    db
      .select({ target: schema.postTargets, account: schema.socialAccounts })
      .from(schema.postTargets)
      .innerJoin(schema.socialAccounts, eq(schema.socialAccounts.socialAccountId, schema.postTargets.socialAccountId))
      .where(eq(schema.postTargets.postId, postId)),
    db.select().from(schema.postTags).where(eq(schema.postTags.postId, postId)),
    composerData(workspaceId, user.timezone, postId),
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

  return (
    <Page
      title={readOnly ? "Post" : post.status === "draft" ? "Edit draft" : "Edit post"}
    >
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
        }}
      />
    </Page>
  );
}
