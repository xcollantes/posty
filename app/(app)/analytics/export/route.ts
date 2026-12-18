import type { NextRequest } from "next/server";
import { parseRange, publishedWithMetrics } from "@/lib/analytics";
import { toCsv } from "@/lib/csv";
import { requireWorkspace } from "@/lib/workspaces";

/** The Analytics page's posts as CSV, for the same dates. */
export async function GET(request: NextRequest) {
  const { user, workspaceId } = await requireWorkspace();
  const range = parseRange(Object.fromEntries(request.nextUrl.searchParams), user.timezone);
  const rows = await publishedWithMetrics({ workspaceId, from: range.start, to: range.end });
  const csv = toCsv([
    ["published_at", "network", "account", "text", "url", "views", "likes", "comments", "shares", "clicks", "metrics_updated_at"],
    ...rows.map((r) => [
      r.publishedAt?.toISOString() ?? null,
      r.network,
      r.account,
      r.text,
      r.url,
      r.views,
      r.likes,
      r.comments,
      r.shares,
      r.clicks,
      r.fetchedAt?.toISOString() ?? null,
    ]),
  ]);
  // The BOM makes Excel read it as UTF-8.
  return new Response(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="posty-${range.from}-to-${range.to}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
