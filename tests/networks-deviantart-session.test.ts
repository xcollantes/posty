import { describe, expect, it } from "vitest";
import { parseSession } from "@/lib/networks/deviantartSession";

const cookie = (name: string, value: string, domain = ".deviantart.com") => ({
  name, value, domain, path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax",
});
const userinfo = cookie("userinfo", encodeURIComponent('__abc;{"username":"Me"}'));
const file = (...cookies: unknown[]) => JSON.stringify({ cookies, origins: [] });

describe("a saved DeviantArt session", () => {
  it("keeps only DeviantArt's cookies", () => {
    const res = parseSession(
      file(userinfo, cookie("auth", "x"), cookie("sid", "y", ".google.com"), cookie("z", "z", "evildeviantart.com")),
      "me",
    );
    expect("cookies" in res && res.cookies.map((c) => c.name)).toEqual(["userinfo", "auth"]);
  });

  it("refuses another account's session, or a signed-out one", () => {
    expect(parseSession(file(userinfo), "someone")).toEqual({
      error: "That session is signed in as Me, not someone.",
    });
    expect(parseSession(file(cookie("auth", "x")), "me")).toHaveProperty("error");
    expect(parseSession(file(cookie("userinfo", "%")), "me")).toHaveProperty("error");
  });

  it("never repeats a bad file back", () => {
    for (const bad of ["secret", "null", "[]", '{"cookies":"secret"}']) {
      const res = parseSession(bad, "me");
      expect(res).toHaveProperty("error");
      expect(JSON.stringify(res)).not.toContain("secret");
    }
  });
});
