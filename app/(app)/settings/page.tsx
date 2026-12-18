import type { Metadata } from "next";
import { asc, eq, sql } from "drizzle-orm";
import { Trash2 } from "lucide-react";
import {
  createMcpToken,
  createUser,
  deletePasskey,
  deleteUser,
  newSignInLink,
  revokeMcpToken,
  saveUserAccess,
  updateProfile,
} from "@/app/actions/library";
import { createWorkspace, deleteWorkspace, renameWorkspace } from "@/app/actions/workspaces";
import { ActionButton, ActionForm } from "@/components/ActionForm";
import { AddPasskey } from "@/components/AddPasskey";
import { Card, Page } from "@/components/ui";
import { type CurrentUser, requireUser } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { listWorkspaces } from "@/lib/workspaces";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const me = await requireUser();
  const passkeys = await db
    .select()
    .from(schema.passkeys)
    .where(eq(schema.passkeys.userId, me.userId))
    .orderBy(asc(schema.passkeys.createdAt));
  const day = (d: Date) => d.toLocaleDateString("en-US", { dateStyle: "medium", timeZone: me.timezone });
  const zones = Intl.supportedValuesOf("timeZone");
  return (
    <Page title="Settings" description={`Signed in as ${me.email}.`}>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Profile">
          <ActionForm action={updateProfile} className="space-y-4">
            <label className="block text-sm font-semibold">
              Name
              <input name="name" defaultValue={me.name} className="input mt-1.5" />
            </label>
            <label className="block text-sm font-semibold">
              Timezone <span className="font-normal text-muted">(used by the queue)</span>
              <select name="timezone" defaultValue={me.timezone} className="input mt-1.5">
                {!zones.includes(me.timezone) && <option value={me.timezone}>{me.timezone}</option>}
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
            </label>
          </ActionForm>
        </Card>

        <Card title="Passkeys" hint="Add one on each device you sign in from." flush>
          <ul className="divide-y divide-line">
            {passkeys.map((p) => (
              <li key={p.passkeyId} className="flex items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold">Added {day(p.createdAt)}</p>
                  <p className="text-muted">{p.lastUsedAt ? `Last used ${day(p.lastUsedAt)}` : "Not used to sign in yet"}</p>
                </div>
                {passkeys.length > 1 && (
                  <ActionButton
                    action={deletePasskey.bind(null, p.passkeyId)}
                    label={<Trash2 className="size-4" />}
                    title="Remove passkey"
                    confirm="Remove this passkey? You're signed out everywhere else, and your MCP tokens stop working."
                    className="icon-btn icon-btn-danger"
                  />
                )}
              </li>
            ))}
          </ul>
          <div className="px-5 py-4">
            <AddPasskey />
          </div>
        </Card>

        <McpTokens me={me} />
        {me.role === "owner" && <OwnerSettings me={me} />}
      </div>
      <p className="hint mt-6">
        Version{" "}
        <a href={`https://github.com/xcollantes/posty/commit/${process.env.APP_VERSION}`} className="font-mono underline">
          {process.env.APP_VERSION}
        </a>
      </p>
    </Page>
  );
}

async function McpTokens({ me }: { me: CurrentUser }) {
  const { mcpTokens, users } = schema;
  const [workspaces, tokens] = await Promise.all([
    listWorkspaces(),
    db
      // Named columns, so the hash stays on the server.
      .select({
        mcpTokenId: mcpTokens.mcpTokenId,
        name: mcpTokens.name,
        workspaceId: mcpTokens.workspaceId,
        isDraftsOnly: mcpTokens.isDraftsOnly,
        lastUsedAt: mcpTokens.lastUsedAt,
        userId: mcpTokens.userId,
        email: users.email,
      })
      .from(mcpTokens)
      .innerJoin(users, eq(users.userId, mcpTokens.userId))
      .where(me.role === "owner" ? undefined : eq(mcpTokens.userId, me.userId))
      .orderBy(asc(mcpTokens.createdAt)),
  ]);
  const nameOf = new Map(workspaces.map((w) => [w.workspaceId, w.name]));
  const when = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: me.timezone });
  return (
    <Card
      title="MCP tokens"
      hint="Let Claude, or another MCP client, work in one workspace as you. README.md has the setup."
      flush
    >
      {me.role === "owner" && process.env.MCP_TOKEN && (
        <p className="border-b border-line px-5 py-3 text-sm text-danger">
          MCP_TOKEN in .env still works, for every workspace. Make tokens here for what uses it, then delete it: the next
          version ignores it.
        </p>
      )}
      <ul className="divide-y divide-line">
        {tokens.map((t) => (
          <li key={t.mcpTokenId} className="flex items-center gap-3 px-5 py-3">
            <div className="min-w-0 flex-1 text-sm">
              <p className="truncate font-semibold">{t.name}</p>
              <p className="text-muted">
                {nameOf.get(t.workspaceId) ?? "A workspace you've left"}
                {t.isDraftsOnly && ", drafts only"}
                {t.userId !== me.userId && `, by ${t.email}`}.{" "}
                {t.lastUsedAt ? `Last used ${when.format(t.lastUsedAt)}` : "Never used"}
              </p>
            </div>
            <ActionButton
              action={revokeMcpToken.bind(null, t.mcpTokenId)}
              label={<Trash2 className="size-4" />}
              title={`Revoke ${t.name}`}
              confirm={`Revoke "${t.name}"? Anything using it stops working right away.`}
              className="icon-btn icon-btn-danger"
              stepUp
            />
          </li>
        ))}
      </ul>
      <div className="border-t border-line px-5 py-4">
        <ActionForm action={createMcpToken} submitLabel="Create token" className="space-y-4" stepUp>
          <label className="block text-sm font-semibold">
            Name
            <input name="name" maxLength={100} placeholder="Claude on my laptop" className="input mt-1.5" required />
          </label>
          <label className="block text-sm font-semibold">
            Workspace
            <select name="workspaceId" className="input mt-1.5">
              {workspaces.map((w) => (
                <option key={w.workspaceId} value={w.workspaceId}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" name="isDraftsOnly" />
            Drafts only <span className="font-normal text-muted">(can&apos;t schedule or publish)</span>
          </label>
        </ActionForm>
      </div>
    </Card>
  );
}

type Access = Map<string, { canPublish: boolean }>;
const plural = (n: number, word: string) => (n === 1 ? `1 ${word}` : `${n} ${word}s`);

/** Role and workspaces for one user. library.ts's accessFrom reads these fields. */
function AccessFields({
  role,
  workspaces,
  current,
}: {
  role: "owner" | "member";
  workspaces: { workspaceId: string; name: string }[];
  current: Access;
}) {
  return (
    // The workspaces only matter for members, so they hide while Owner is picked.
    <div className="group space-y-4">
      <label className="block text-sm font-semibold">
        Role
        <select name="role" defaultValue={role} className="input mt-1.5">
          <option value="member">Member: only the workspaces below</option>
          <option value="owner">Owner: every workspace, accounts, users and settings</option>
        </select>
      </label>
      <div className="space-y-2 group-has-[option[value=owner]:checked]:hidden">
        {workspaces.map((w) => {
          const access = current.get(w.workspaceId);
          return (
            <label key={w.workspaceId} className="flex items-center gap-3 text-sm font-semibold">
              <span className="min-w-0 flex-1 truncate">{w.name}</span>
              <select
                name={`access:${w.workspaceId}`}
                defaultValue={access ? (access.canPublish ? "publish" : "write") : workspaces.length === 1 ? "write" : ""}
                className="input w-auto"
              >
                <option value="">No access</option>
                <option value="write">Writes, needs approval</option>
                <option value="publish">Publishes and approves</option>
              </select>
            </label>
          );
        })}
      </div>
    </div>
  );
}

async function OwnerSettings({ me }: { me: CurrentUser }) {
  const [users, members, passkeyUsers, workspaces, itemCounts] = await Promise.all([
    db.select().from(schema.users).orderBy(asc(schema.users.createdAt)),
    db.select().from(schema.workspaceMembers),
    db.selectDistinct({ userId: schema.passkeys.userId }).from(schema.passkeys),
    listWorkspaces(),
    // Only what blocks deleting a workspace (see the foreign keys in lib/db/schema.ts).
    db.execute<{ workspace_id: string; n: number }>(sql`
      select workspace_id, count(*)::int as n from (
        select workspace_id from social_accounts
        union all select workspace_id from posts
        union all select workspace_id from ideas
        union all select workspace_id from media
      ) as items group by workspace_id`),
  ]);
  const enrolled = new Set(passkeyUsers.map((p) => p.userId));
  const items = new Map(itemCounts.map((c) => [c.workspace_id, c.n]));
  const accessOf = (userId: string): Access =>
    new Map(members.filter((m) => m.userId === userId).map((m) => [m.workspaceId, m]));
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  return (
    <>
        <Card
          title="Workspaces"
          hint="One per company. Each has its own accounts, posts, ideas, media, tags, snippets, queue and app credentials. Changing a network's app means reconnecting that network's accounts."
          flush
        >
          <ul className="divide-y divide-line">
            {workspaces.map((w) => {
              const n = items.get(w.workspaceId) ?? 0;
              return (
                <li key={w.workspaceId} className="flex items-start gap-2 px-5 py-3">
                  <ActionForm action={renameWorkspace.bind(null, w.workspaceId)} className="min-w-0 flex-1 space-y-2">
                    <input
                      name="name"
                      defaultValue={w.name}
                      aria-label={`Name of ${w.name}`}
                      maxLength={100}
                      className="input"
                      required
                    />
                    <p className="hint">
                      {n === 1 ? "1 account, post, idea or file" : `${n} accounts, posts, ideas and files`}
                    </p>
                  </ActionForm>
                  {n === 0 && workspaces.length > 1 && (
                    <ActionButton
                      action={deleteWorkspace.bind(null, w.workspaceId)}
                      label={<Trash2 className="size-4" />}
                      title={`Delete ${w.name}`}
                      confirm={`Delete the workspace "${w.name}"? Its tags, snippets, queue times and app credentials go with it, and the credentials can't be recovered.`}
                      className="icon-btn icon-btn-danger"
                      stepUp
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </Card>

        <Card title="Add a workspace">
          <ActionForm action={createWorkspace} submitLabel="Add workspace" className="space-y-4">
            <label className="block text-sm font-semibold">
              Name
              <input name="name" maxLength={100} className="input mt-1.5" required />
            </label>
          </ActionForm>
        </Card>

        <Card title="Users" flush>
          <ul className="divide-y divide-line">
            {users.map((u) => (
              <li key={u.userId} className="flex items-start gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{u.name || u.email}</p>
                  {u.name && <p className="truncate text-sm text-muted">{u.email}</p>}
                  {u.userId !== me.userId && u.email !== adminEmail && (
                    <details className="mt-1 text-sm">
                      <summary className="cursor-pointer text-muted">
                        {u.role === "owner" ? "Owner" : `Member of ${plural(accessOf(u.userId).size, "workspace")}`}
                      </summary>
                      <ActionForm action={saveUserAccess.bind(null, u.userId)} className="mt-3 space-y-4" stepUp>
                        <AccessFields role={u.role} workspaces={workspaces} current={accessOf(u.userId)} />
                      </ActionForm>
                    </details>
                  )}
                  {!enrolled.has(u.userId) && (
                    // Only until their first passkey; newSignInLink enforces it.
                    <ActionForm action={newSignInLink.bind(null, u.userId)} submitLabel="New sign-in link" className="mt-2" stepUp />
                  )}
                </div>
                {u.userId === me.userId ? (
                  <span className="chip bg-link/12 text-link">You</span>
                ) : u.email === adminEmail ? (
                  <span className="chip bg-soft text-muted">Admin</span>
                ) : (
                  <ActionButton
                    action={deleteUser.bind(null, u.userId)}
                    label={<Trash2 className="size-4" />}
                    title="Remove"
                    confirm={`Remove ${u.email}?`}
                    className="icon-btn icon-btn-danger"
                    stepUp
                  />
                )}
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Add a user" hint="You get a one-time link to send them. They create a passkey with it.">
          <ActionForm action={createUser} submitLabel="Add user" className="space-y-4" stepUp>
            <label className="block text-sm font-semibold">
              Name
              <input name="name" className="input mt-1.5" />
            </label>
            <label className="block text-sm font-semibold">
              Email
              <input name="email" type="email" className="input mt-1.5" required />
            </label>
            <AccessFields role="member" workspaces={workspaces} current={new Map()} />
          </ActionForm>
        </Card>
    </>
  );
}
