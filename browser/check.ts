// The last check before the helper clicks Submit. Pure, so it's tested without
// a browser (tests/browser-check.test.ts).

export type Mature = "none" | "moderate" | "strict";
export type Wanted = { tiers: string[]; mature: Mature; reasons: string[] };
export type Control = { role: string; name: string; checked: boolean };

export const SUBSCRIBERS = /^your subscribers\b/i;
export const MATURE = /^mature\b/i;
export const LEVELS = { moderate: /^moderate\b/i, strict: /^strict\b/i };
/** DeviantArt's reasons, by the value Posty stores. */
export const REASONS: Record<string, RegExp> = {
  nudity: /^nudity\b/i,
  sexual: /^sexual\b/i,
  gore: /^(violence|gore)\b/i,
  language: /^strong language\b/i,
  ideology: /^ideolog/i,
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Matches a tier's control: its title, optionally followed by a price. */
export const tierName = (title: string) =>
  new RegExp(`^${escape(title)}(\\W*\\$\\s?[\\d.,]+.*)?$`);

/** The radios, checkboxes and switches in a Playwright aria snapshot. */
export function controls(snapshot: string): Control[] {
  const found: Control[] = [];
  for (const line of snapshot.split("\n")) {
    const m = /^\s*- '?(radio|checkbox|switch)(?: ("(?:[^"\\]|\\.)*"))?(.*)$/.exec(line);
    if (!m) continue;
    const name = m[2] ? (JSON.parse(m[2]) as string) : "";
    // Reason: a half-checked box is "[checked=mixed]", and counts as checked.
    found.push({ role: m[1], name, checked: m[3].includes("[checked") });
  }
  return found;
}

/**
 * Why this form must not be submitted; empty if it's safe. `audience` is the
 * part of the page with the audience and tiers, `page` is all of it. Anything
 * unexpected is a problem: a wrong guess here makes paid art public.
 */
export function tierProblems(
  audience: Control[],
  page: Control[],
  wanted: Wanted,
): string[] {
  const problems: string[] = [];
  const on = audience.filter((c) => c.checked);
  const radios = on.filter((c) => c.role === "radio");
  if (radios.length !== 1 || !SUBSCRIBERS.test(radios[0].name)) {
    problems.push("the audience isn't Your subscribers");
  }
  const ticked = on.filter((c) => c.role !== "radio").map((c) => c.name);
  if (!wanted.tiers.length) problems.push("no tier was asked for");
  for (const tier of wanted.tiers) {
    if (ticked.filter((name) => tierName(tier).test(name)).length !== 1) {
      problems.push(`the tier ${tier} isn't ticked`);
    }
  }
  for (const name of ticked) {
    if (!wanted.tiers.some((tier) => tierName(tier).test(name))) {
      problems.push(`"${name}" is ticked too`);
    }
  }

  const isOn = (re: RegExp) => page.some((c) => c.checked && re.test(c.name));
  if (wanted.mature === "none") {
    if (isOn(MATURE)) problems.push("it's marked as mature");
  } else {
    if (!isOn(LEVELS[wanted.mature])) {
      problems.push(`the mature level isn't ${wanted.mature}`);
    }
    for (const [reason, re] of Object.entries(REASONS)) {
      if (isOn(re) !== wanted.reasons.includes(reason)) {
        problems.push(`the mature reason ${reason} is wrong`);
      }
    }
  }
  return problems;
}
