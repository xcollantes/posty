import { TZDate } from "@date-fns/tz";
import type { RepeatRule } from "@/lib/db/schema";

export const REPEATS: Record<RepeatRule["every"], string> = { day: "Every day", week: "Every week", month: "Every month" };

/** "Every week until 2027-01-31" */
export const repeatLabel = (rule: Pick<RepeatRule, "every" | "until">) =>
  REPEATS[rule.every] + (rule.until ? ` until ${rule.until}` : "");

const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/**
 * When a post due at `at` goes out next, and the rule for that copy. Null once
 * the rule has ended. Times missed while the worker was down are skipped.
 * Wall-clock time in the rule's timezone, so 9:00 stays 9:00 across DST.
 */
export function nextRepeat(at: Date, rule: RepeatRule, now = new Date()): { at: Date; rule: RepeatRule } | null {
  const local = new TZDate(at.getTime(), rule.timezone);
  const [y, m, d] = [local.getFullYear(), local.getMonth(), local.getDate()];
  // Reason: the 31st becomes the 28th in February and should be the 31st again
  // in March. A post moved to another day by hand keeps its new day.
  const day = rule.day && d === lastDay(y, m) ? Math.max(rule.day, d) : d;
  for (let n = 1; ; n++) {
    const month = rule.every === "month" ? m + n : m;
    const date = rule.every === "month" ? Math.min(day, lastDay(y, month)) : d + n * (rule.every === "week" ? 7 : 1);
    const next = new TZDate(y, month, date, local.getHours(), local.getMinutes(), rule.timezone);
    if (next.getTime() <= now.getTime()) continue;
    if (rule.until && next.toISOString().slice(0, 10) > rule.until) return null;
    return { at: new Date(next.getTime()), rule: rule.every === "month" ? { ...rule, day } : rule };
  }
}
