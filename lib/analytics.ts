import { TZDate } from "@date-fns/tz";
import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export type MetricsFilter = {
  /** By the post's workspace, so history stays put when an account moves. */
  workspaceId?: string;
  from?: Date;
  to?: Date;
  accountIds?: string[];
  tagIds?: string[];
  postIds?: string[];
  limit?: number;
};

/** Published targets, newest first, each with its latest metrics snapshot. */
export async function publishedWithMetrics(filter: MetricsFilter = {}) {
  const latest = db
    .selectDistinctOn([schema.postMetrics.postTargetId])
    .from(schema.postMetrics)
    .orderBy(schema.postMetrics.postTargetId, desc(schema.postMetrics.fetchedAt))
    .as("latest");
  const query = db
    .select({
      postTargetId: schema.postTargets.postTargetId,
      postId: schema.postTargets.postId,
      url: schema.postTargets.url,
      publishedAt: schema.postTargets.publishedAt,
      network: schema.socialAccounts.network,
      accountId: schema.postTargets.socialAccountId,
      account: schema.socialAccounts.name,
      text: sql<string>`${schema.posts.content}->'parts'->0->>'text'`,
      views: latest.views,
      likes: latest.likes,
      comments: latest.comments,
      shares: latest.shares,
      clicks: latest.clicks,
      fetchedAt: latest.fetchedAt,
    })
    .from(schema.postTargets)
    .innerJoin(schema.posts, eq(schema.posts.postId, schema.postTargets.postId))
    .innerJoin(schema.socialAccounts, eq(schema.socialAccounts.socialAccountId, schema.postTargets.socialAccountId))
    .leftJoin(latest, eq(latest.postTargetId, schema.postTargets.postTargetId))
    .where(
      and(
        eq(schema.postTargets.status, "published"),
        filter.workspaceId ? eq(schema.posts.workspaceId, filter.workspaceId) : undefined,
        filter.from && gte(schema.postTargets.publishedAt, filter.from),
        filter.to && lte(schema.postTargets.publishedAt, filter.to),
        filter.accountIds && inArray(schema.postTargets.socialAccountId, filter.accountIds),
        filter.postIds && inArray(schema.postTargets.postId, filter.postIds),
        filter.tagIds &&
          inArray(
            schema.postTargets.postId,
            db.select({ postId: schema.postTags.postId }).from(schema.postTags).where(inArray(schema.postTags.tagId, filter.tagIds)),
          ),
      ),
    )
    .orderBy(desc(schema.postTargets.publishedAt))
    .$dynamic();
  return filter.limit ? query.limit(filter.limit) : query;
}

// null = the network never reported this number (shown as a dash, not 0).
export type Totals = {
  posts: number;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  clicks: number | null;
};

const add = (a: number | null, b: number | null) => (b === null ? a : (a ?? 0) + b);
const EMPTY: Totals = { posts: 0, views: null, likes: null, comments: null, shares: null, clicks: null };

type Row = Awaited<ReturnType<typeof publishedWithMetrics>>[number];

export function totalsByNetwork(rows: Row[]): Map<string, Totals> {
  const totals = new Map<string, Totals>();
  for (const r of rows) {
    const t = totals.get(r.network) ?? { ...EMPTY };
    t.posts++;
    t.views = add(t.views, r.views);
    t.likes = add(t.likes, r.likes);
    t.comments = add(t.comments, r.comments);
    t.shares = add(t.shares, r.shares);
    t.clicks = add(t.clicks, r.clicks);
    totals.set(r.network, t);
  }
  return totals;
}

export const sumTotals = (totals: Iterable<Totals>): Totals =>
  [...totals].reduce<Totals>(
    (s, t) => ({
      posts: s.posts + t.posts,
      views: add(s.views, t.views),
      likes: add(s.likes, t.likes),
      comments: add(s.comments, t.comments),
      shares: add(s.shares, t.shares),
      clicks: add(s.clicks, t.clicks),
    }),
    EMPTY,
  );

const DAY = 86_400_000;
/** The date somewhere, as YYYY-MM-DD. */
const dateIn = (timezone: string, at: Date | number) => new TZDate(+at, timezone).toISOString().slice(0, 10);
/** Calendar days since 1970, so DST can't make a day 23 hours long. */
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;
const dateOf = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);

export type Range = { from: string; to: string; start: Date; end: Date };

/** The dates in a page's ?from= and ?to=, both included. Defaults to the last 30 days. */
export function parseRange(params: Record<string, unknown>, timezone: string, now = new Date()): Range {
  const valid = (v: unknown) =>
    typeof v === "string" && /^[12]\d{3}-\d\d-\d\d$/.test(v) && !Number.isNaN(dayNumber(v)) && dateOf(dayNumber(v)) === v ? v : null;
  const last = valid(params.to) ?? dateIn(timezone, now);
  const first = valid(params.from) ?? dateOf(dayNumber(last) - 29);
  const [from, to] = first <= last ? [first, last] : [last, first];
  const midnight = (date: string, plusDays = 0) => {
    const [y, m, d] = date.split("-").map(Number);
    return new TZDate(y, m - 1, d + plusDays, timezone).getTime();
  };
  return { from, to, start: new Date(midnight(from)), end: new Date(midnight(to, 1) - 1) };
}

/** Links for "the last n days". */
export const lastDays = (n: number, timezone: string, now = new Date()) => {
  const to = dateIn(timezone, now);
  return { from: dateOf(dayNumber(to) - n + 1), to };
};

export type Metric = keyof Totals;

/** A metric by when posts were published: per day, week or month, whichever leaves readable bars. */
export function overTime(rows: Row[], metric: Metric, range: Range, timezone: string) {
  const days = dayNumber(range.to) - dayNumber(range.from) + 1;
  const step = days <= 31 ? "day" : days <= 190 ? "week" : "month";
  const first = dayNumber(range.from);
  const keyOf = (day: number) =>
    step === "month" ? dateOf(day).slice(0, 7) : dateOf(first + Math.floor((day - first) / (step === "week" ? 7 : 1)) * (step === "week" ? 7 : 1));
  const published = rows.filter((r) => r.publishedAt).map((r) => ({ row: r, day: dayNumber(dateIn(timezone, r.publishedAt!)) }));
  // Reason: a range back to 1990 shouldn't draw 400 empty months.
  const start = step === "month" ? Math.max(first, Math.min(...published.map((p) => p.day), dayNumber(range.to))) : first;
  const bars = new Map<string, Row[]>();
  for (let day = start; day <= dayNumber(range.to); day++) if (!bars.has(keyOf(day))) bars.set(keyOf(day), []);
  for (const { row, day } of published) bars.get(keyOf(day))?.push(row);
  const fmt = new Intl.DateTimeFormat("en", {
    timeZone: "UTC",
    ...(step === "month" ? { month: "short", year: "numeric" } : { month: "short", day: "numeric" }),
  });
  return {
    step,
    bars: [...bars].map(([key, group]) => ({
      label: (step === "week" ? "Week of " : "") + fmt.format(new Date(step === "month" ? `${key}-01` : key)),
      value: sumTotals(totalsByNetwork(group).values())[metric],
      posts: group.length,
    })),
  };
}

const MIN_POSTS = 10;

/**
 * The hours this workspace's posts did best, at most five. Likes, comments and
 * shares, each post against its own account's average, so a big account doesn't
 * outvote a small one. `score` 1.5 means half again as many as usual.
 * ponytail: past averages only. They can't tell the hour from what was posted.
 */
export function bestTimes(rows: Row[], timezone: string) {
  const posts = rows.flatMap((r) => {
    const engagement = add(add(r.likes, r.comments), r.shares);
    return engagement === null || !r.publishedAt ? [] : [{ accountId: r.accountId, at: new TZDate(+r.publishedAt, timezone), engagement }];
  });
  const byAccount = Map.groupBy(posts, (p) => p.accountId);
  const scored = [...byAccount.values()].flatMap((group) => {
    const average = group.reduce((n, p) => n + p.engagement, 0) / group.length;
    return average ? group.map((p) => ({ at: p.at, score: p.engagement / average })) : [];
  });
  if (scored.length < MIN_POSTS) return [];
  return [...Map.groupBy(scored, (p) => p.at.getDay() * 24 + p.at.getHours())]
    .map(([slot, group]) => ({
      dayOfWeek: Math.floor(slot / 24),
      time: `${String(slot % 24).padStart(2, "0")}:00`,
      posts: group.length,
      // Two imaginary average posts, so one lucky post doesn't top the list.
      score: (group.reduce((n, p) => n + p.score, 0) + 2) / (group.length + 2),
    }))
    .filter((t) => t.posts >= 2 && t.score > 1.05)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
}
