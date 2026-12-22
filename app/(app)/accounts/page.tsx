import type { Metadata } from "next";
import { asc, eq } from "drizzle-orm";
import { CircleAlert, CircleCheck, Info } from "lucide-react";
import { Avatar } from "@/components/composer/Preview";
import { NetworkLogo } from "@/components/NetworkLogo";
import { Card, Page } from "@/components/ui";
import { db, schema } from "@/lib/db";
import { networks } from "@/lib/networks";
import { CREDENTIALS, type CredentialProvider, isCredentialProvider, NETWORK_IDS, NETWORKS, type NetworkId } from "@/lib/networks/catalog";
import { redirectUriFor } from "@/lib/oauth";
import { daysFromNow } from "@/lib/time";
import { credentialStatus } from "@/lib/vault";
import { listWorkspaces, requireWorkspace } from "@/lib/workspaces";
import { AccountRowActions, CredentialForm, FormConnect, OAuthPreForm, TierPosts } from "./AccountForms";

export const metadata: Metadata = { title: "Accounts" };

export default async function AccountsPage({ searchParams }: PageProps<"/accounts">) {
  const { user, workspaceId } = await requireWorkspace();
  const isOwner = user.role === "owner";
  const { error, connected, elsewhere, network } = await searchParams;
  const inOther = Number(elsewhere) || 0;
  const workspaces = await listWorkspaces();
  const moveTo = workspaces.filter((w) => w.workspaceId !== workspaceId);
  const workspaceName = workspaces.find((w) => w.workspaceId === workspaceId)?.name ?? "this workspace";
  const creds = new Map((await credentialStatus(workspaceId)).map((c) => [c.provider, c]));
  const rows = await db
    .select()
    .from(schema.socialAccounts)
    .where(eq(schema.socialAccounts.workspaceId, workspaceId))
    .orderBy(asc(schema.socialAccounts.name));
  // Same network order as the connect list below.
  const accounts = NETWORK_IDS.flatMap((id) => rows.filter((a) => a.network === id));
  const fmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: user.timezone });
  const day = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: user.timezone });
  // Write-only: the page shows whether credentials are set, never their values.
  const credentialForm = (provider: CredentialProvider) => (
    <CredentialForm
      workspaceId={workspaceId}
      provider={provider}
      label={provider === "gcs" ? "Media bucket" : NETWORKS[provider].label}
      fields={CREDENTIALS[provider]}
      isSet={creds.has(provider)}
    />
  );
  const credentials = (provider: CredentialProvider) => {
    const c = creds.get(provider);
    return (
      <div className="space-y-1">
        <p className="text-sm text-muted">
          App credentials for {workspaceName}:{" "}
          {c ? `set, updated ${day.format(c.updatedAt)}${c.updatedBy ? ` by ${c.updatedBy}` : ""}` : "not set"}
        </p>
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold">{c ? "Change" : "Add"} app credentials</summary>
          {credentialForm(provider)}
        </details>
      </div>
    );
  };
  const soon = daysFromNow(10);

  return (
    <Page title="Accounts" description="The social accounts Posty posts to.">
      <div className="space-y-6">
        {/* Opaque cards, not tinted ones: they can sit on the dark hero. */}
        {typeof error === "string" && (
          <p role="alert" className="card flex items-center gap-2 px-5 py-3 text-sm font-semibold text-danger">
            <CircleAlert className="size-4 shrink-0" />
            {error}
          </p>
        )}
        {inOther > 0 && (
          <p className="card flex items-center gap-2 px-5 py-3 text-sm font-semibold">
            <Info className="size-4 shrink-0" />
            {inOther} {network} account{inOther === 1 ? " is" : "s are"} in another workspace, so we left{" "}
            {inOther === 1 ? "it" : "them"} there. Switch to that workspace to move {inOther === 1 ? "it" : "them"} here.
          </p>
        )}
        {connected === "0" ? (
          !inOther && <p className="card flex items-center gap-2 px-5 py-3 text-sm font-semibold">
            <Info className="size-4 shrink-0" />
            Refreshed the {network} account you already had. To add a different one, switch accounts (or sign out) on{" "}
            {network} in this browser, then Connect again.
          </p>
        ) : (
          typeof connected === "string" && (
            <p className="card flex items-center gap-2 px-5 py-3 text-sm font-semibold text-ok">
              <CircleCheck className="size-4 shrink-0" />
              Connected {connected} new account{connected === "1" ? "" : "s"}.
            </p>
          )
        )}

        <Card title="Connected accounts" flush className="overflow-hidden">
          {accounts.length === 0 ? (
            <p className="hint p-5">{isOwner ? "None yet. Add one below." : "None yet. An owner can add them."}</p>
          ) : (
            <ul className="divide-y divide-line">
              {accounts.map((a) => {
                const id = a.network as NetworkId;
                const info = NETWORKS[id];
                const expiring = !networks[id].refresh && a.expiresAt && a.expiresAt < soon;
                return (
                  <li key={a.socialAccountId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4">
                    <NetworkLogo network={id} />
                    <div className="min-w-0 grow basis-48 leading-tight">
                      <p className="font-semibold">{info.label}</p>
                      <div className="mt-1 flex items-center gap-1.5 text-sm text-muted">
                        <Avatar account={{ avatar: a.avatar, name: a.name }} size={20} />
                        <span className="min-w-0 break-words">
                          {a.name}
                          {a.username && ` · ${a.username}`}
                        </span>
                      </div>
                    </div>
                    {a.needsReconnect ? (
                      <span className="chip bg-danger/12 text-danger">Reconnect needed</span>
                    ) : expiring ? (
                      <span className="chip bg-danger/12 text-danger">Expires {fmt.format(a.expiresAt!)}</span>
                    ) : !a.isActive ? (
                      <span className="chip bg-soft text-muted">Paused</span>
                    ) : (
                      <span className="chip bg-ok/12 text-ok">Active</span>
                    )}
                    {isOwner && (
                      <div className="ml-auto sm:w-36">
                        <AccountRowActions
                          socialAccountId={a.socialAccountId}
                          isActive={a.isActive}
                          moveTo={moveTo}
                          reconnectHref={
                            info.connectKind === "oauth" && id !== "mastodon" ? `/api/connect/${id}/start` : null
                          }
                        />
                      </div>
                    )}
                    {isOwner && id === "deviantart" && (
                      <TierPosts
                        socialAccountId={a.socialAccountId}
                        savedAt={
                          typeof a.meta.webSessionSavedAt === "string" ? day.format(new Date(a.meta.webSessionSavedAt)) : null
                        }
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        {isOwner && (<>
        <Card
          title="Add an account"
          flush
          hint={
            <>
              Most networks need a developer app first: click Set up and add its keys, per workspace (docs/networks.md has
              the steps). Bluesky, Mastodon, Telegram, Discord, SubscribeStar and XenForo forums don&apos;t.
              Connect again to add another account on the same network. X, LinkedIn, Pinterest, DeviantArt, Fanvue, Patreon and Threads
              use whichever account this browser is signed in to, so switch accounts there first. Facebook, YouTube
              and Google Business Profile add everything the login manages, so move any extras to their own workspace.
            </>
          }
        >
          <ul className="divide-y divide-line">
            {NETWORK_IDS.map((id) => {
              const info = NETWORKS[id];
              const connect = networks[id].connect;
              const needsApp = isCredentialProvider(id);
              const needsSetup = needsApp && !creds.has(id);
              const form =
                connect.kind === "form" ? (
                  <FormConnect network={id} fields={connect.fields} />
                ) : connect.preFields ? (
                  <OAuthPreForm network={id} fields={connect.preFields} />
                ) : null;
              const summary = (
                <>
                  <NetworkLogo network={id} />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{info.label}</p>
                    {info.warning && <p className="hint">{info.warning}</p>}
                  </div>
                </>
              );
              const redirectUri = connect.kind === "oauth" && (
                <details className="text-xs text-muted">
                  <summary className="cursor-pointer">Redirect URI</summary>
                  <code className="break-all">{redirectUriFor(id)}</code>
                </details>
              );
              return (
                <li key={id} className="px-5 py-4">
                  {needsSetup || form ? (
                    // The row is the toggle, so its button opens the form below it.
                    <details className="group">
                      <summary className="flex cursor-pointer list-none items-center gap-4 [&::-webkit-details-marker]:hidden">
                        {summary}
                        <span className="btn group-open:bg-soft">{needsSetup ? "Set up" : "Connect"}</span>
                      </summary>
                      <div className="mt-4 space-y-3 sm:pl-14">
                        {needsSetup ? credentialForm(id) : form}
                        {redirectUri}
                      </div>
                    </details>
                  ) : (
                    <>
                      <div className="flex items-center gap-4">
                        {summary}
                        <a href={`/api/connect/${id}/start`} className="btn" aria-label={`Connect ${info.label}`}>
                          Connect
                        </a>
                      </div>
                      <div className="mt-2 space-y-2 sm:pl-14">
                        {needsApp && credentials(id)}
                        {redirectUri}
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>

        <Card
          title="Media bucket"
          hint={
            <>
              Instagram, Threads, Facebook video and Google Business Profile fetch media by URL. With a private Google
              Cloud Storage bucket here, Posty copies each file to it and hands them a 1-hour signed link
              (docs/media-bucket.md). Without one, they get the PUBLIC_MEDIA_URL link.
            </>
          }
        >
          {credentials("gcs")}
        </Card>
        </>)}
      </div>
    </Page>
  );
}
