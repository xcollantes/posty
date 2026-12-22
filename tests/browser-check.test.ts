import { describe, expect, it } from "vitest";
import { controls, tierProblems, type Wanted } from "../browser/check";

const form = (over: Partial<Record<"audience" | "gold" | "plus" | "rest", string>> = {}) =>
  controls(`- group "Who can see your deviation?":
  - radio "Everyone"${over.audience === "everyone" ? " [checked]" : ""}
  - radio "Your subscribers"${over.audience === "everyone" ? "" : " [checked]"}
  - checkbox "Gold $5.00"${over.gold ?? " [checked]"}
  - checkbox "Gold Plus $9.00"${over.plus ?? ""}
${over.rest ?? ""}`);
const gold: Wanted = { tiers: ["Gold"], mature: "none", reasons: [] };
const check = (c: ReturnType<typeof form>, wanted = gold) => tierProblems(c, c, wanted);

describe("the check before Submit", () => {
  it("passes only the exact audience and tiers", () => {
    expect(check(form())).toEqual([]);
    expect(check(form({ plus: " [checked]" }), { ...gold, tiers: ["Gold", "Gold Plus"] })).toEqual([]);
  });

  it("refuses a public, wider or narrower audience", () => {
    expect(check(form({ audience: "everyone" }))).not.toEqual([]);
    expect(check(form({ plus: " [checked]" }))).toEqual(['"Gold Plus $9.00" is ticked too']);
    expect(check(form({ plus: " [checked=mixed]" }))).not.toEqual([]);
    expect(check(form({ gold: "" }))).toEqual(["the tier Gold isn't ticked"]);
    expect(check(form(), { ...gold, tiers: [] })).not.toEqual([]);
    expect(check([])).not.toEqual([]);
  });

  it("refuses art with the wrong mature label", () => {
    const strict: Wanted = { ...gold, mature: "strict", reasons: ["nudity"] };
    const page = (rest: string) => [...form(), ...controls(rest)];
    const problems = (rest: string, wanted = strict) => tierProblems(form(), page(rest), wanted);
    const right = '- switch "Mature content" [checked]\n- radio "Strict" [checked]\n- checkbox "Nudity" [checked]\n- checkbox "Sexual themes"';
    expect(problems(right)).toEqual([]);
    expect(problems("")).not.toEqual([]);
    expect(problems(right.replace("Strict", "Moderate"))).toEqual(["the mature level isn't strict"]);
    expect(problems(`${right} [checked]`)).toEqual(["the mature reason sexual is wrong"]);
    expect(problems(right, gold)).toEqual(["it's marked as mature"]);
  });
});
