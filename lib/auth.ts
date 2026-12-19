import { and, eq, gt, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db, schema } from "@/lib/db";
import { randomToken, sha256 } from "@/lib/crypto";
import { appUrl } from "@/lib/env";

const COOKIE = "posty_session";
const SESSION_DAYS = 30;

/** What an action answers when stepUpFresh() is false. */
export const STEP_UP = "Confirm it's you with your passkey, then try again.";

export type CurrentUser = { userId: string; email: string; name: string; timezone: string; role: "owner" | "member" };
/** Someone acting through an MCP token. `via` is its name, for the activity log. */
export type Actor = CurrentUser & { via?: string };

export async function createSession(userId: string) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await db.insert(schema.sessions).values({ sessionId: sha256(token), userId, expiresAt });
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    secure: appUrl().startsWith("https://"),
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

/**
 * Sign the user out on every device and revoke their MCP tokens, then start a
 * fresh session here. For a lost device or a recovered account.
 */
export async function restartSessions(userId: string) {
  await db.delete(schema.mcpTokens).where(eq(schema.mcpTokens.userId, userId));
  await db.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
  await createSession(userId);
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) {
    await db.delete(schema.sessions).where(eq(schema.sessions.sessionId, sha256(token)));
  }
  jar.delete(COOKIE);
}

/** The signed-in user for this request, or null. Memoized per request. */
export const getUser = cache(async (): Promise<CurrentUser | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const [row] = await db
    .select({
      userId: schema.users.userId,
      email: schema.users.email,
      name: schema.users.name,
      timezone: schema.users.timezone,
      role: schema.users.role,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.userId, schema.sessions.userId))
    .where(
      and(eq(schema.sessions.sessionId, sha256(token)), gt(schema.sessions.expiresAt, new Date())),
    );
  return row ?? null;
});

export async function requireUser(): Promise<CurrentUser> {
  const user = await getUser();
  if (!user) redirect("/login");
  return user;
}

/** For actions only owners see. Members who call one anyway get an error page. */
export async function requireOwner(): Promise<CurrentUser> {
  const user = await requireUser();
  if (user.role !== "owner") throw new Error("Only an owner can do this");
  return user;
}

/** The current session's id (sha256 of its cookie), or null. */
async function sessionId(): Promise<string | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  return token ? sha256(token) : null;
}

/**
 * True when this session confirmed a passkey in the last 5 minutes. Uses
 * the DB clock, like markStepUp, so app and DB clocks can't disagree.
 */
export async function stepUpFresh(): Promise<boolean> {
  const id = await sessionId();
  if (!id) return false;
  const [row] = await db
    .select({ id: schema.sessions.sessionId })
    .from(schema.sessions)
    .where(
      and(
        eq(schema.sessions.sessionId, id),
        gt(schema.sessions.expiresAt, sql`now()`),
        gt(schema.sessions.verifiedAt, sql`now() - interval '5 minutes'`),
      ),
    );
  return Boolean(row);
}

/**
 * Record a passkey check on this session only. Sign-in doesn't count:
 * restartSessions makes sessions without one.
 */
export async function markStepUp() {
  const id = await sessionId();
  if (id) await db.update(schema.sessions).set({ verifiedAt: sql`now()` }).where(eq(schema.sessions.sessionId, id));
}
