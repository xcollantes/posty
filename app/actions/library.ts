"use server";

import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { COSEALG, isoBase64URL, isoUint8Array } from "@simplewebauthn/server/helpers";
import { and, count, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createSession, destroySession, markStepUp, requireOwner, requireUser, restartSessions, STEP_UP, stepUpFresh } from "@/lib/auth";
import { sign, unsign } from "@/lib/crypto";
import { db, schema } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { deleteMediaIfUnused, setAltText } from "@/lib/media";
import { createToken } from "@/lib/mcp-tokens";
import { consumeSignInLink, findSignInLink, issueSignInLink, rp, SIGN_IN_LINK_DAYS } from "@/lib/passkeys";
import { listWorkspaces, requireRow, requireWorkspace } from "@/lib/workspaces";

type FormState = { error?: string; ok?: string } | undefined;
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

// ---- Session (passkeys) ----

// The challenge lives in a short-lived signed cookie between the options
// call and the verify call. Registration and step-up also bind it to one user.
const CHALLENGE_COOKIE = "posty_webauthn";
type Challenge = { challenge: string; userId?: string; stepUp?: boolean };

async function saveChallenge(c: Challenge) {
  (await cookies()).set(CHALLENGE_COOKIE, sign(c, 300), {
    httpOnly: true,
    secure: appUrl().startsWith("https://"),
    sameSite: "lax",
    path: "/",
    maxAge: 300,
  });
}

async function takeChallenge(): Promise<Challenge | null> {
  const jar = await cookies();
  const saved = unsign<Challenge>(jar.get(CHALLENGE_COOKIE)?.value);
  jar.delete(CHALLENGE_COOKIE);
  return saved;
}

const LINK_GONE = "This link expired or was already used. Ask another Posty user for a new one.";

// Reason: the library also offers ML-DSA-44 when Node has it, but that is
// experimental Web Crypto in Node 24; a Node upgrade could orphan such keys.
const ALGORITHMS = [COSEALG.EdDSA, COSEALG.ES256, COSEALG.RS256];

export async function passkeyLoginOptions() {
  // No allowCredentials: the browser offers any Posty passkey on the device.
  const options = await generateAuthenticationOptions({ rpID: rp().rpID, userVerification: "required" });
  await saveChallenge({ challenge: options.challenge });
  return options;
}

/** The passkey that signed `challenge`, after updating its counter, or null. */
async function verifyAssertion(response: AuthenticationResponseJSON, challenge: string) {
  if (typeof response?.id !== "string") return null;
  const [key] = await db.select().from(schema.passkeys).where(eq(schema.passkeys.passkeyId, response.id));
  if (!key) return null;
  const { rpID, origin } = rp();
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      credential: {
        id: key.passkeyId,
        publicKey: isoBase64URL.toBuffer(key.publicKey),
        counter: key.counter,
        transports: key.transports,
      },
      requireUserVerification: true,
    });
    if (!verified) return null;
    await db
      .update(schema.passkeys)
      .set({ counter: authenticationInfo.newCounter, lastUsedAt: new Date() })
      .where(eq(schema.passkeys.passkeyId, key.passkeyId));
  } catch {
    // Reason: `response` comes straight from the client; malformed fields throw.
    return null;
  }
  return key;
}

export async function passkeyLogin(response: AuthenticationResponseJSON, next: string): Promise<FormState> {
  const saved = await takeChallenge();
  if (!saved || saved.stepUp || typeof response?.id !== "string") return { error: "Sign-in timed out. Try again." };
  const key = await verifyAssertion(response, saved.challenge);
  if (!key) return { error: "That passkey isn't registered with Posty." };
  await createSession(key.userId);
  redirect(safeNext(next));
}

/**
 * Options for confirming it's you (step-up) before a sensitive change, or
 * `fresh` when this session already did in the last 5 minutes.
 */
export async function stepUpOptions() {
  const user = await requireUser();
  if (await stepUpFresh()) return { fresh: true as const };
  const keys = await db
    .select({ id: schema.passkeys.passkeyId, transports: schema.passkeys.transports })
    .from(schema.passkeys)
    .where(eq(schema.passkeys.userId, user.userId));
  const options = await generateAuthenticationOptions({
    rpID: rp().rpID,
    userVerification: "required",
    allowCredentials: keys,
  });
  await saveChallenge({ challenge: options.challenge, userId: user.userId, stepUp: true });
  return { options };
}

/** Check a step-up assertion: it must be this user's own passkey. */
export async function stepUp(response: AuthenticationResponseJSON): Promise<{ error?: string }> {
  const user = await requireUser();
  const saved = await takeChallenge();
  if (!saved?.stepUp || saved.userId !== user.userId) return { error: "Timed out. Try again." };
  const key = await verifyAssertion(response, saved.challenge);
  if (key?.userId !== user.userId) return { error: "That isn't one of your passkeys." };
  await markStepUp();
  return {};
}

/** Options for adding a passkey: to the signed-in user, or via a sign-in link. */
export async function passkeyRegisterOptions(token?: string) {
  const user = token ? await findSignInLink(token) : await requireUser();
  if (!user) return { error: LINK_GONE };
  // Reason: a stolen session must not be able to add its own passkey.
  if (!token && !(await stepUpFresh())) return { stepUp: true as const, error: STEP_UP };
  const existing = await db
    .select({ id: schema.passkeys.passkeyId, transports: schema.passkeys.transports })
    .from(schema.passkeys)
    .where(eq(schema.passkeys.userId, user.userId));
  const { rpID, rpName } = rp();
  const options = await generateRegistrationOptions({
    rpName,
    rpID,
    userName: user.email,
    userDisplayName: user.name,
    userID: isoUint8Array.fromUTF8String(user.userId),
    attestationType: "none",
    excludeCredentials: existing,
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    supportedAlgorithmIDs: ALGORITHMS,
  });
  await saveChallenge({ challenge: options.challenge, userId: user.userId });
  return { options };
}

export async function passkeyRegister(response: RegistrationResponseJSON, token?: string): Promise<FormState> {
  const fail = { error: "Couldn't save that passkey. Try again." };
  const saved = await takeChallenge();
  if (!saved?.userId || saved.stepUp) return { error: "Timed out. Try again." };
  // Without a link, only the signed-in user may add to their own account.
  if (!token && (await requireUser()).userId !== saved.userId) return fail;
  if (!token && !(await stepUpFresh())) return { error: STEP_UP };
  const { rpID, origin } = rp();
  let credential;
  try {
    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response,
      expectedChallenge: saved.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGORITHMS,
    });
    if (!verified) return fail;
    credential = registrationInfo.credential;
  } catch {
    return fail;
  }
  // Single use, and it must still belong to the user the options were for.
  if (token && (await consumeSignInLink(token)) !== saved.userId) return { error: LINK_GONE };
  try {
    // Plain insert, never upsert: a forged response can claim any credential ID.
    await db.insert(schema.passkeys).values({
      passkeyId: credential.id,
      userId: saved.userId,
      publicKey: isoBase64URL.fromBuffer(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports ?? [],
    });
  } catch {
    return { error: "That passkey is already registered." };
  }
  if (token) {
    // Links serve recovery and resets, so sign the account out everywhere
    // else. A link issued by someone else can't take over an account quietly.
    await restartSessions(saved.userId);
    redirect("/calendar");
  }
  revalidatePath("/settings");
  return { ok: "Passkey added" };
}

export async function deletePasskey(passkeyId: string) {
  const user = await requireUser();
  const mine = eq(schema.passkeys.userId, user.userId);
  const [{ n }] = await db.select({ n: count() }).from(schema.passkeys).where(mine);
  // Removing the last one would lock the user out.
  if (n <= 1) return;
  const removed = await db
    .delete(schema.passkeys)
    .where(and(mine, eq(schema.passkeys.passkeyId, passkeyId)))
    .returning({ passkeyId: schema.passkeys.passkeyId });
  // Usually a lost device: end the session it may still hold.
  if (removed.length) await restartSessions(user.userId);
  revalidatePath("/settings");
}

/** Only same-origin paths; rejects //host, /\host and control characters. */
function safeNext(next: string): string {
  if (!/^\/(?![\/\\])/.test(next) || /[\\\x00-\x1f]/.test(next)) return "/calendar";
  const base = new URL(appUrl());
  const target = new URL(next, base);
  // Check the normalized result too: "/a/..//evil.com" becomes "//evil.com".
  const path = `/${target.pathname.replace(/^[\/\\]+/, "")}`;
  return target.origin === base.origin ? `${path}${target.search}` : "/calendar";
}

export async function logout() {
  await destroySession();
  redirect("/login");
}

// ---- Media ----

export async function updateAltText(mediaId: string, altText: string): Promise<{ error?: string }> {
  const access = await requireRow("media", mediaId);
  if (!access) return { error: "File not found" };
  const { error } = await setAltText(mediaId, altText, access.canPublish);
  return { error };
}

export async function deleteMedia(mediaId: string): Promise<{ error?: string }> {
  if (!(await requireRow("media", mediaId))) return { error: "File not found" };
  const result = await deleteMediaIfUnused(mediaId);
  if (!result.error) revalidatePath("/media-library");
  return result;
}

// ---- Snippets, tags, queue ----

export async function createSnippet(_prev: FormState, form: FormData): Promise<FormState> {
  const { workspaceId } = await requireWorkspace();
  const kind = str(form, "kind") === "template" ? "template" : "hashtags";
  const name = str(form, "name");
  const body = str(form, "body");
  if (!name || !body) return { error: "Name and text are required" };
  await db.insert(schema.snippets).values({ workspaceId, kind, name, body });
  revalidatePath("/snippets");
  return { ok: "Saved" };
}

export async function deleteSnippet(snippetId: string) {
  if (!(await requireRow("snippet", snippetId))) return;
  await db.delete(schema.snippets).where(eq(schema.snippets.snippetId, snippetId));
  revalidatePath("/snippets");
}

export async function createTag(_prev: FormState, form: FormData): Promise<FormState> {
  const { workspaceId } = await requireWorkspace();
  const name = str(form, "name");
  if (!name) return { error: "Name is required" };
  const color = /^#[0-9a-f]{6}$/i.test(str(form, "color")) ? str(form, "color") : "#0ea5e9";
  await db
    .insert(schema.tags)
    .values({ workspaceId, name, color })
    .onConflictDoUpdate({ target: [schema.tags.workspaceId, schema.tags.name], set: { color } });
  revalidatePath("/tags");
  return { ok: "Saved" };
}

export async function deleteTag(tagId: string) {
  if (!(await requireRow("tag", tagId))) return;
  await db.delete(schema.tags).where(eq(schema.tags.tagId, tagId));
  revalidatePath("/tags");
}

export async function addQueueSlot(_prev: FormState, form: FormData): Promise<FormState> {
  const { workspaceId } = await requireWorkspace();
  const time = str(form, "time");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: "Pick a time" };
  const days = form.getAll("day").map(Number).filter((d) => d >= 0 && d <= 6);
  if (!days.length) return { error: "Pick at least one day" };
  await db.insert(schema.queueSlots).values(days.map((dayOfWeek) => ({ workspaceId, dayOfWeek, time })));
  revalidatePath("/queue");
  return { ok: "Added" };
}

export async function deleteQueueSlot(queueSlotId: string) {
  if (!(await requireRow("queueSlot", queueSlotId))) return;
  await db.delete(schema.queueSlots).where(eq(schema.queueSlots.queueSlotId, queueSlotId));
  revalidatePath("/queue");
}

// ---- MCP tokens ----

export async function createMcpToken(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  if (!(await stepUpFresh())) return { error: STEP_UP };
  const name = str(form, "name").slice(0, 100);
  if (!name) return { error: "Name is required" };
  const workspaceId = str(form, "workspaceId");
  if (!(await listWorkspaces()).some((w) => w.workspaceId === workspaceId)) return { error: "Unknown workspace" };
  const token = await createToken({ userId: user.userId, workspaceId, name, isDraftsOnly: form.has("isDraftsOnly") });
  revalidatePath("/settings");
  return { ok: `Copy this token now, it isn't shown again: ${token}` };
}

/** Your own tokens, or anyone's for an owner. */
export async function revokeMcpToken(mcpTokenId: string): Promise<FormState> {
  const user = await requireUser();
  if (!(await stepUpFresh())) return { error: STEP_UP };
  const mine = user.role === "owner" ? undefined : eq(schema.mcpTokens.userId, user.userId);
  await db.delete(schema.mcpTokens).where(and(eq(schema.mcpTokens.mcpTokenId, mcpTokenId), mine));
  revalidatePath("/settings");
}

// ---- Settings & users ----

export async function updateProfile(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  const timezone = str(form, "timezone");
  if (!Intl.supportedValuesOf("timeZone").includes(timezone) && timezone !== "UTC") return { error: "Unknown timezone" };
  await db
    .update(schema.users)
    .set({ name: str(form, "name") || user.name, timezone })
    .where(eq(schema.users.userId, user.userId));
  revalidatePath("/", "layout");
  return { ok: "Saved" };
}

type AccessInput = { role: "owner" | "member"; workspaces: { workspaceId: string; canPublish: boolean }[] };

/** The role and workspaces picked in AccessFields. */
async function accessFrom(form: FormData): Promise<AccessInput | { error: string }> {
  if (str(form, "role") === "owner") return { role: "owner", workspaces: [] };
  const workspaces = (await listWorkspaces()).flatMap(({ workspaceId }) => {
    const level = str(form, `access:${workspaceId}`);
    return level === "write" || level === "publish" ? [{ workspaceId, canPublish: level === "publish" }] : [];
  });
  return workspaces.length ? { role: "member", workspaces } : { error: "Give them at least one workspace" };
}

async function setAccess(tx: Pick<typeof db, "update" | "delete" | "insert">, userId: string, access: AccessInput) {
  await tx.update(schema.users).set({ role: access.role }).where(eq(schema.users.userId, userId));
  await tx.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, userId));
  if (access.workspaces.length) {
    await tx.insert(schema.workspaceMembers).values(access.workspaces.map((w) => ({ ...w, userId })));
  }
}

/** Why this user's access or account can't be changed here, or null. */
async function protectedUser(me: string, userId: string): Promise<string | null> {
  if (me === userId) return "Ask another owner to change your own account";
  const [user] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.userId, userId));
  // Reason: MCP acts as this user, and it's the one the server's owner set up.
  const isAdmin = user && user.email === process.env.ADMIN_EMAIL?.toLowerCase();
  return isAdmin ? "That's the ADMIN_EMAIL user, who is always an owner" : null;
}

export async function saveUserAccess(userId: string, _prev: FormState, form: FormData): Promise<FormState> {
  const me = await requireOwner();
  if (!(await stepUpFresh())) return { error: STEP_UP };
  const problem = await protectedUser(me.userId, userId);
  if (problem) return { error: problem };
  const access = await accessFrom(form);
  if ("error" in access) return access;
  await db.transaction((tx) => setAccess(tx, userId, access));
  revalidatePath("/settings");
  return { ok: "Saved" };
}

export async function createUser(_prev: FormState, form: FormData): Promise<FormState> {
  await requireOwner();
  if (!(await stepUpFresh())) return { error: STEP_UP };
  const access = await accessFrom(form);
  if ("error" in access) return access;
  const email = str(form, "email").toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) return { error: "Enter a valid email" };
  let userId: string;
  try {
    userId = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(schema.users)
        .values({ email, name: str(form, "name") || email.split("@")[0] })
        .returning({ userId: schema.users.userId });
      await setAccess(tx, row.userId, access);
      return row.userId;
    });
  } catch {
    return { error: "That email is already in use" };
  }
  revalidatePath("/settings");
  return newSignInLink(userId);
}

/**
 * A one-time link for a user who has no passkey yet. Users with one can't get
 * links here, or any user could add a passkey to anyone's account; getting
 * them back in after losing every device takes server access (signin-link).
 */
export async function newSignInLink(userId: string): Promise<FormState> {
  await requireOwner();
  // Reason: a link is a new passkey, so a stolen session could mint one.
  if (!(await stepUpFresh())) return { error: STEP_UP };
  const [{ n }] = await db.select({ n: count() }).from(schema.passkeys).where(eq(schema.passkeys.userId, userId));
  if (n > 0) return { error: "They already have a passkey. To reset it, run the signin-link script on the server." };
  const url = await issueSignInLink(userId);
  return { ok: `Send them this link (one use, valid ${SIGN_IN_LINK_DAYS} days): ${url}` };
}

export async function deleteUser(userId: string): Promise<FormState> {
  const me = await requireOwner();
  if (!(await stepUpFresh())) return { error: STEP_UP };
  const problem = await protectedUser(me.userId, userId);
  if (problem) return { error: problem };
  await db.delete(schema.users).where(eq(schema.users.userId, userId));
  revalidatePath("/settings");
}
