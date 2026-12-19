/** Posts from a spreadsheet: one row each, saved through savePostAs. */
import { TZDate } from "@date-fns/tz";
import { eq } from "drizzle-orm";
import type { CurrentUser } from "@/lib/auth";
import { parseCsv } from "@/lib/csv";
import { db, schema } from "@/lib/db";
import { defaultOptions, NETWORKS, type NetworkId } from "@/lib/networks/catalog";
import { savePostAs, tagIdsFor, validateTargets, type SavePostInput } from "@/lib/posts";

const COLUMNS = ["text", "accounts", "scheduled_at", "tags"];
const MAX_ROWS = 200;
const MAX_ERRORS = 10;

type Account = typeof schema.socialAccounts.$inferSelect;

const list = (value: string) => value.split(";").map((v) => v.trim()).filter(Boolean);

/** "2027-01-15 09:00" in the user's timezone, or ISO 8601 with an offset. */
export function parseWhen(value: string, timezone: string): Date | null {
  const match = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d?):(\d\d)(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:\d\d)?$/.exec(value);
  if (!match) return null;
  const [y, mo, d, h, mi] = match.slice(1, 6).map(Number);
  // Reason: Date rolls February 30 over to March 2 instead of refusing it.
  if (new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d || mo > 12 || h > 23 || mi > 59) return null;
  const at = match[6] ? new Date(value.replace(" ", "T")) : new TZDate(y, mo - 1, d, h, mi, timezone);
  return Number.isNaN(at.getTime()) ? null : new Date(at.getTime());
}

/** "bluesky", or "bluesky:name" when the workspace has several. */
function findAccount(ref: string, accounts: Account[]): Account | string {
  const [network, ...rest] = ref.toLowerCase().split(":");
  const name = rest.join(":").trim().replace(/^@/, "");
  if (!(network.trim() in NETWORKS)) return `"${ref}" isn't a network. Use one of: ${Object.keys(NETWORKS).join(", ")}`;
  const found = accounts.filter(
    (a) => a.network === network.trim() && (!name || [a.name, a.username].some((n) => n?.toLowerCase().replace(/^@/, "") === name)),
  );
  if (found.length === 1) return found[0];
  return found.length ? `"${ref}" matches ${found.length} accounts, so add a name, like ${network}:${found[0].username ?? found[0].name}` : `No connected account matches "${ref}"`;
}

/**
 * Save every row as a draft, or on its date with `schedule`. Everything is
 * checked first, so a file with a mistake adds nothing.
 */
export async function importPosts(
  user: CurrentUser,
  workspaceId: string,
  csv: string,
  schedule: boolean,
): Promise<{ count: number; error?: string }> {
  let rows: string[][];
  try {
    rows = parseCsv(csv);
  } catch (err) {
    return { count: 0, error: (err as Error).message };
  }
  const header = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
  const unknown = header.filter((h) => h && !COLUMNS.includes(h));
  if (!header.includes("text")) return { count: 0, error: "The first row must name the columns, with at least text" };
  if (unknown.length) return { count: 0, error: `Unknown column: ${unknown.join(", ")}. Use ${COLUMNS.join(", ")}` };
  // Row numbers as a spreadsheet shows them.
  const filled = rows.map((cells, i) => ({ cells, row: i + 2 })).filter(({ cells }) => cells.some((c) => c.trim()));
  if (!filled.length) return { count: 0, error: "There are no posts in this file" };
  if (filled.length > MAX_ROWS) return { count: 0, error: `That's ${filled.length} posts. Import up to ${MAX_ROWS} at a time` };

  const accounts = (await db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.workspaceId, workspaceId))).filter((a) => a.isActive);
  const errors: string[] = [];
  const inputs: { row: number; tags: string[]; input: SavePostInput }[] = [];
  for (const { cells, row } of filled) {
    const get = (column: string) => cells[header.indexOf(column)]?.trim() ?? "";
    const problems: string[] = [];
    if (!get("text")) problems.push("text is empty");
    const found = list(get("accounts")).map((ref) => findAccount(ref, accounts));
    problems.push(...found.filter((f) => typeof f === "string"));
    const targets = [...new Set(found.filter((f) => typeof f !== "string"))].map((a) => ({
      socialAccountId: a.socialAccountId,
      override: null,
      options: defaultOptions(a.network as NetworkId),
    }));
    const when = get("scheduled_at");
    const at = when ? parseWhen(when, user.timezone) : null;
    if (when && !at) problems.push(`"${when}" isn't a date like 2027-01-15 09:00`);
    const parts = [{ text: get("text"), mediaIds: [] }];
    const goesOut = schedule && at !== null;
    if (goesOut) {
      if (at.getTime() <= Date.now()) problems.push(`${when} has passed`);
      if (!targets.length && !problems.length) problems.push("choose at least one account to schedule it");
      problems.push(...(await validateTargets(targets, parts, at)));
    }
    errors.push(...problems.map((p) => `Row ${row}: ${p}`));
    inputs.push({
      row,
      tags: list(get("tags")),
      input: { workspaceId, parts, targets, tagIds: [], mode: goesOut ? "schedule" : "draft", scheduledAt: at?.toISOString() ?? null },
    });
  }
  if (errors.length) {
    const more = errors.length > MAX_ERRORS ? `\n…and ${errors.length - MAX_ERRORS} more` : "";
    return { count: 0, error: `Nothing was added.\n${errors.slice(0, MAX_ERRORS).join("\n")}${more}` };
  }
  for (const [count, { row, tags, input }] of inputs.entries()) {
    const result = await savePostAs(user, { ...input, tagIds: await tagIdsFor(tags, workspaceId) });
    if (!result.ok) return { count, error: `Row ${row}: ${result.error}. The ${count} posts above it were added, so remove them before you try again.` };
  }
  return { count: inputs.length };
}
