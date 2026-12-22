"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { mergeMeta, moveAccountTo, saveConnected, toAccount, withFreshToken } from "@/lib/accounts";
import { requireOwner, STEP_UP, stepUpFresh } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { networks } from "@/lib/networks";
import { isCredentialProvider, type NetworkId } from "@/lib/networks/catalog";
import { parseSession } from "@/lib/networks/deviantartSession";
import { buildCredential, deleteCredential, encryptFor, getCredential, saveCredential, tokenAad } from "@/lib/vault";
import { activeWorkspaceId, listWorkspaces } from "@/lib/workspaces";

export async function connectWithForm(networkId: string, values: Record<string, string>): Promise<{ error?: string }> {
  await requireOwner();
  const network = networks[networkId as NetworkId];
  if (!network || network.connect.kind !== "form") return { error: "Unknown network" };
  try {
    const workspaceId = await activeWorkspaceId();
    const { elsewhere } = await saveConnected(networkId, await network.connect.verify(values, workspaceId), workspaceId);
    revalidatePath("/accounts");
    return elsewhere ? { error: "That account is in another workspace. Switch to that workspace to move it here." } : {};
  } catch (err) {
    return { error: (err as Error).message };
  }
}

export async function disconnectAccount(socialAccountId: string): Promise<{ error?: string }> {
  await requireOwner();
  if (!(await stepUpFresh())) return { error: STEP_UP };
  // Cascades to post_targets; posts already published stay on the network.
  await db.delete(schema.socialAccounts).where(eq(schema.socialAccounts.socialAccountId, socialAccountId));
  revalidatePath("/", "layout");
  return {};
}

export async function setAccountActive(socialAccountId: string, isActive: boolean) {
  await requireOwner();
  await db
    .update(schema.socialAccounts)
    .set({ isActive })
    .where(eq(schema.socialAccounts.socialAccountId, socialAccountId));
  revalidatePath("/", "layout");
}

export async function moveAccount(socialAccountId: string, workspaceId: string): Promise<{ error?: string }> {
  await requireOwner();
  const result = await moveAccountTo(socialAccountId, workspaceId);
  if (!result.error) revalidatePath("/", "layout");
  return result;
}

/** Reload network data (e.g. Pinterest boards) and test the token. */
export async function refreshAccount(socialAccountId: string): Promise<{ error?: string }> {
  await requireOwner();
  try {
    const [row] = await db
      .select()
      .from(schema.socialAccounts)
      .where(eq(schema.socialAccounts.socialAccountId, socialAccountId));
    if (!row) return { error: "Account not found" };
    const network = networks[row.network as NetworkId];
    const acct = network.refresh ? await withFreshToken(socialAccountId, true) : await toAccount(row);
    if (network.refreshMeta) {
      const meta = await network.refreshMeta(acct);
      await db
        .update(schema.socialAccounts)
        .set({ meta: mergeMeta(meta) })
        .where(eq(schema.socialAccounts.socialAccountId, socialAccountId));
    }
    revalidatePath("/accounts");
    return {};
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/**
 * Save the signed-in DeviantArt session that tier posts use, or remove it when
 * `file` is null. It's a login, so it needs the same passkey check as app keys.
 */
export async function saveDeviantArtSession(socialAccountId: string, file: string | null): Promise<{ error?: string }> {
  await requireOwner();
  if (!(await stepUpFresh())) return { error: STEP_UP };
  const a = schema.socialAccounts;
  const [row] = await db
    .select()
    .from(a)
    .where(and(eq(a.socialAccountId, socialAccountId), eq(a.network, "deviantart")));
  if (!row) return { error: "Account not found" };
  let meta = sql`${a.meta} - '{webSessionEnc,webSessionSavedAt}'::text[]`;
  if (file !== null) {
    const session = parseSession(String(file), row.username ?? row.name);
    if ("error" in session) return session;
    const aad = tokenAad("deviantart", row.providerAccountId, "web-session");
    const sealed = await encryptFor(row.workspaceId, aad, JSON.stringify(session.cookies));
    meta = sql`${a.meta} || jsonb_build_object(
      'webSessionEnc', ${sealed}::text, 'webSessionSavedAt', ${new Date().toISOString()}::text)`;
  }
  // Reason: a session sealed with this workspace's key is no use if it just moved.
  await db
    .update(a)
    .set({ meta })
    .where(and(eq(a.socialAccountId, socialAccountId), eq(a.workspaceId, row.workspaceId)));
  revalidatePath("/accounts");
  return {};
}

type CredentialResult = { ok?: true; error?: string; stepUp?: true };

/**
 * Credential changes need a passkey check in the last 5 minutes. The page
 * passes `workspaceId` rather than this reading the cookie, so switching
 * workspace in another tab can't redirect a save.
 */
async function refuseCredentialChange(workspaceId: string): Promise<CredentialResult | null> {
  if (!(await stepUpFresh())) return { stepUp: true };
  if (!(await listWorkspaces()).some((w) => w.workspaceId === workspaceId)) return { error: "Unknown workspace" };
  return null;
}

/** Save app credentials. Never returns them: the browser only learns {ok}. */
export async function saveCredentials(
  workspaceId: string,
  provider: string,
  values: Record<string, string>,
): Promise<CredentialResult> {
  const user = await requireOwner();
  // Reason: Mastodon registrations (mastodon:<origin>) are written by connect only.
  if (!isCredentialProvider(provider)) return { error: "Unknown provider" };
  const refused = await refuseCredentialChange(workspaceId);
  if (refused) return refused;
  const built = buildCredential(provider, values, await getCredential(workspaceId, provider));
  if ("error" in built) return { error: built.error };
  await saveCredential(workspaceId, provider, built.data, user.userId);
  revalidatePath("/accounts");
  return { ok: true };
}

export async function deleteCredentials(workspaceId: string, provider: string): Promise<CredentialResult> {
  const user = await requireOwner();
  if (!isCredentialProvider(provider)) return { error: "Unknown provider" };
  const refused = await refuseCredentialChange(workspaceId);
  if (refused) return refused;
  await deleteCredential(workspaceId, provider, user.userId);
  revalidatePath("/accounts");
  return { ok: true };
}
