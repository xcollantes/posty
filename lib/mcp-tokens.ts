/** Bearer tokens for /api/mcp. Each one is a user's, for one workspace. */
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { accessTo } from "@/lib/access";
import { bearerOk, randomToken, sha256 } from "@/lib/crypto";
import { db, schema } from "@/lib/db";

// Makes a leaked token easy to recognise, and skips the lookup for anything else.
const PREFIX = "posty_";

/** What a request may do. A null workspace means every one the user can open. */
export type McpScope = { workspaceId: string | null; isDraftsOnly: boolean };

const userColumns = {
  userId: schema.users.userId,
  email: schema.users.email,
  name: schema.users.name,
  timezone: schema.users.timezone,
  role: schema.users.role,
};

/** Make a token and return it. Only its hash is kept, so this is the one time it can be read. */
export async function createToken(values: {
  userId: string;
  workspaceId: string;
  name: string;
  isDraftsOnly: boolean;
}): Promise<string> {
  const token = PREFIX + randomToken();
  await db.insert(schema.mcpTokens).values({ ...values, tokenHash: sha256(token) });
  return token;
}

/** The user and scope behind an Authorization header, or null. */
export async function authenticate(header: string | null) {
  // ponytail: the old one-token-for-everything setting, for installs that still
  // have it. Delete this block, and the warning in Settings, after one release.
  if (bearerOk(header, process.env.MCP_TOKEN)) {
    const [user] = await db.select(userColumns).from(schema.users).where(eq(schema.users.email, process.env.ADMIN_EMAIL?.toLowerCase() ?? ""));
    return user ? { user: { ...user, via: "MCP_TOKEN" }, scope: { workspaceId: null, isDraftsOnly: false } as McpScope } : null;
  }
  const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token?.startsWith(PREFIX)) return null;
  const { mcpTokens, users } = schema;
  const [row] = await db
    .select({ token: mcpTokens, user: userColumns })
    .from(mcpTokens)
    .innerJoin(users, eq(users.userId, mcpTokens.userId))
    .where(eq(mcpTokens.tokenHash, sha256(token)));
  // Reason: a token does what its user can do now, not when it was made.
  if (!row || !(await accessTo(row.user, row.token.workspaceId))) return null;
  // At most one write a minute, however busy the client is.
  await db
    .update(mcpTokens)
    .set({ lastUsedAt: sql`now()` })
    .where(
      and(
        eq(mcpTokens.mcpTokenId, row.token.mcpTokenId),
        or(isNull(mcpTokens.lastUsedAt), lt(mcpTokens.lastUsedAt, sql`now() - interval '1 minute'`)),
      ),
    );
  return {
    user: { ...row.user, via: row.token.name },
    scope: { workspaceId: row.token.workspaceId, isDraftsOnly: row.token.isDraftsOnly } as McpScope,
  };
}

const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 20;
const failures = new Map<string, number>();
let windowStart = 0;

/**
 * Count a refused token. True once this address has had too many.
 * Only refused requests get here: addresses can be shared (Claude's cloud
 * sessions are), so someone else's bad token must not lock out a good one.
 * ponytail: in memory, so it resets on restart and counts per app process.
 */
export function tooManyFailures(address: string): boolean {
  if (Date.now() - windowStart > WINDOW_MS || failures.size > 10_000) {
    failures.clear();
    windowStart = Date.now();
  }
  const n = (failures.get(address) ?? 0) + 1;
  failures.set(address, n);
  if (n === MAX_FAILURES) console.warn(`${new Date().toISOString()} MCP: ${n} refused tokens from ${address}`);
  return n > MAX_FAILURES;
}
