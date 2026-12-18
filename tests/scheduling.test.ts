/** Repeat dates, CSV and analytics maths. No database. */
import { describe, expect, it } from "vitest";
import { bestTimes, lastDays, overTime, parseRange } from "@/lib/analytics";
import { parseCsv, toCsv } from "@/lib/csv";
import type { RepeatRule } from "@/lib/db/schema";
import { parseWhen } from "@/lib/import-posts";
import { nextRepeat } from "@/lib/repeat";

const LA = "America/Los_Angeles";
type Row = Parameters<typeof overTime>[0][number];
const row = (publishedAt: string, extra: Partial<Row> = {}): Row => ({
  postTargetId: "t",
  postId: "p",
  url: null,
  publishedAt: new Date(publishedAt),
  network: "bluesky",
  accountId: "a",
  account: "A",
  text: "",
  views: null,
  likes: null,
  comments: null,
  shares: null,
  clicks: null,
  fetchedAt: null,
  ...extra,
});

describe("nextRepeat", () => {
  const rule = (every: RepeatRule["every"], until: string | null = null): RepeatRule => ({ every, until, timezone: LA });
  const next = (at: string, r: RepeatRule, now = at) => nextRepeat(new Date(at), r, new Date(now));

  it("keeps the wall-clock time across DST", () => {
    // 9:00 PST on Saturday, then 9:00 PDT on Sunday March 14, 2027.
    expect(next("2027-03-13T17:00:00Z", rule("day"))?.at.toISOString()).toBe("2027-03-14T16:00:00.000Z");
    expect(next("2027-03-13T17:00:00Z", rule("week"))?.at.toISOString()).toBe("2027-03-20T16:00:00.000Z");
  });

  it("goes back to the 31st after a short month", () => {
    const feb = next("2027-01-31T20:00:00Z", rule("month"))!;
    expect(feb.at.toISOString()).toBe("2027-02-28T20:00:00.000Z");
    const mar = nextRepeat(feb.at, feb.rule, feb.at)!;
    expect(mar.at.toISOString()).toBe("2027-03-31T19:00:00.000Z");
    // Moved to the 5th by hand: it stays on the 5th.
    expect(nextRepeat(new Date("2027-02-05T20:00:00Z"), feb.rule, new Date("2027-02-05T20:00:00Z"))?.at.toISOString()).toBe(
      "2027-03-05T20:00:00.000Z",
    );
  });

  it("skips times missed while the worker was down", () => {
    expect(next("2027-01-01T17:00:00Z", rule("day"), "2027-01-05T18:00:00Z")?.at.toISOString()).toBe("2027-01-06T17:00:00.000Z");
  });

  it("goes out on its last date and not after", () => {
    // 22:00 in Los Angeles is already the next day in UTC.
    expect(next("2027-01-02T06:00:00Z", rule("day", "2027-01-02"))).not.toBeNull();
    expect(next("2027-01-03T06:00:00Z", rule("day", "2027-01-02"))).toBeNull();
  });
});

describe("CSV", () => {
  it("reads quotes, commas, line breaks, CRLF and Excel's BOM", () => {
    expect(parseCsv('\uFEFFtext,tags\r\n"Hi, ""you""\nthere",a;b\r\nplain,\r\n')).toEqual([
      ["text", "tags"],
      ['Hi, "you"\nthere', "a;b"],
      ["plain", ""],
    ]);
    expect(parseCsv("a,b")).toEqual([["a", "b"]]);
    expect(parseCsv("a,")).toEqual([["a", ""]]);
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv(`"${"x".repeat(500_000)}"`)[0][0]).toHaveLength(500_000);
  });

  it("says where a broken quote is", () => {
    expect(() => parseCsv('a\nb\n"c')).toThrow(/Line 3/);
    expect(() => parseCsv('a\nb "c" d')).toThrow(/Line 2/);
  });

  it("writes what it can read, and defuses formulas", () => {
    expect(parseCsv(toCsv([['a "b", c\nd', 5, null]]))).toEqual([['a "b", c\nd', "5", ""]]);
    expect(toCsv([["=HYPERLINK(1)", "@me", -5]])).toBe("'=HYPERLINK(1),'@me,-5\r\n");
  });
});

describe("import dates", () => {
  it("reads the user's timezone or an offset, and refuses dates that don't exist", () => {
    expect(parseWhen("2027-01-15 09:00", LA)?.toISOString()).toBe("2027-01-15T17:00:00.000Z");
    expect(parseWhen("2027-01-15T09:00:00+01:00", LA)?.toISOString()).toBe("2027-01-15T08:00:00.000Z");
    expect(parseWhen("2027-01-15T09:00Z", LA)?.toISOString()).toBe("2027-01-15T09:00:00.000Z");
    for (const bad of ["2027-02-30 09:00", "2027-13-01 09:00", "2027-01-15 24:00", "1/15/2027 9:00", "2027-01-15"]) {
      expect(parseWhen(bad, LA), bad).toBeNull();
    }
  });
});

describe("analytics", () => {
  const now = new Date("2027-03-20T05:00:00Z"); // still the 19th in Los Angeles

  it("covers whole days in the user's timezone, and ignores nonsense", () => {
    const range = parseRange({ from: "2027-03-14", to: "2027-03-14" }, LA, now);
    expect([range.start.toISOString(), range.end.toISOString()]).toEqual(["2027-03-14T08:00:00.000Z", "2027-03-15T06:59:59.999Z"]);
    expect(parseRange({ from: "nope", to: ["x"] }, LA, now)).toMatchObject({ from: "2027-02-18", to: "2027-03-19" });
    expect(parseRange({ from: "2027-02-30" }, LA, now)).toMatchObject(lastDays(30, LA, now));
    expect(parseRange({ from: "2027-03-02", to: "2027-03-01" }, LA, now)).toMatchObject({ from: "2027-03-01", to: "2027-03-02" });
  });

  it("puts each post in its local day, week or month, with the empty ones", () => {
    const range = (from: string, to: string) => parseRange({ from, to }, LA, now);
    const rows = [row("2027-03-03T05:00:00Z", { views: 5 }), row("2027-03-01T20:00:00Z", { views: 2 }), row("2027-03-01T21:00:00Z")];
    const daily = overTime(rows, "views", range("2027-03-01", "2027-03-03"), LA);
    expect(daily).toEqual({
      step: "day",
      bars: [
        { label: "Mar 1", value: 2, posts: 2 },
        { label: "Mar 2", value: 5, posts: 1 },
        { label: "Mar 3", value: null, posts: 0 },
      ],
    });
    const weekly = overTime(rows, "posts", range("2027-02-01", "2027-03-19"), LA);
    expect([weekly.step, weekly.bars.length, weekly.bars[4]]).toEqual(["week", 7, { label: "Week of Mar 1", value: 3, posts: 3 }]);
    // Starts with the first post, not in 1990.
    expect(overTime(rows, "views", range("1990-01-01", "2027-04-15"), LA).bars.map((b) => b.label)).toEqual(["Mar 2027", "Apr 2027"]);
  });

  it("finds the hours that beat each account's own average", () => {
    const at = (day: number, hour: number) => `2027-03-${String(day).padStart(2, "0")}T${hour}:30:00Z`;
    // Tuesdays at 17:30 UTC do well on both accounts; the big account alone would favour Wednesdays.
    const rows = [2, 9, 16].flatMap((tuesday) => [
      row(at(tuesday, 17), { accountId: "small", likes: 9 }),
      row(at(tuesday + 1, 17), { accountId: "small", likes: 3 }),
      row(at(tuesday, 17), { accountId: "big", likes: 1100 }),
      row(at(tuesday + 1, 17), { accountId: "big", likes: 1000 }),
    ]);
    const best = bestTimes(rows, "UTC");
    expect(best).toEqual([{ dayOfWeek: 2, time: "17:00", posts: 6, score: expect.any(Number) }]);
    expect(best[0].score).toBeGreaterThan(1.1);
    expect(bestTimes(rows, LA)[0]).toMatchObject({ dayOfWeek: 2, time: expect.stringMatching(/09:00|10:00/) });
    expect(bestTimes(rows.slice(0, 9), "UTC")).toEqual([]);
  });
});
