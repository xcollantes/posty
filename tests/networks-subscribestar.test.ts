import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { safeMeta } from "@/lib/networks/catalog";
import { subscribestar } from "@/lib/networks/subscribestar";
import type { Account, FormConnect } from "@/lib/networks/types";

const { verify } = subscribestar.connect as FormConnect;
const connect = (page: string, tiers = "Gold") => verify({ page, tiers }, "w1");

// Reason: SubscribeStar's terms ban automated access, so Posty never calls it.
const fetched = vi.fn();
beforeEach(() => vi.stubGlobal("fetch", fetched));
afterEach(() => {
  vi.unstubAllGlobals();
  expect(fetched).not.toHaveBeenCalled();
});

describe("subscribestar", () => {
  it.each([
    ["https://subscribestar.adult/my-page", "https://subscribestar.adult/my-page", "my-page"],
    // Reason: the link keeps its capitals, in case SubscribeStar minds them.
    ["https://www.subscribestar.art/My-Page/", "https://www.subscribestar.art/My-Page", "My-Page"],
    [" https://subscribestar.art/my-page?ref=1#top ", "https://subscribestar.art/my-page", "my-page"],
  ])("connects %s as the same page", async (page, profileUrl, name) => {
    expect(await connect(page)).toEqual([
      {
        providerAccountId: "my-page",
        name,
        accessToken: "",
        meta: { profileUrl, tiers: [{ value: "Gold", label: "Gold" }] },
      },
    ]);
  });

  it.each([
    "",
    "my-page",
    "https://subscribestar.adult/",
    "https://subscribestar.adult/posts/123",
    "https://subscribestar.com/my-page",
    "https://subscribestar.adult.evil.com/my-page",
    "https://evil.com/subscribestar.adult/my-page",
    "https://notsubscribestar.adult/my-page",
    "http://subscribestar.adult/my-page",
    "javascript:alert(1)//subscribestar.adult/my-page",
  ])("refuses %j", async (page) => {
    await expect(connect(page)).rejects.toThrow("Enter your page's address");
  });

  it("keeps each tier once and needs at least one", async () => {
    const [account] = await connect("https://subscribestar.adult/me", " Free Tier, Gold ,, Gold");
    expect(account.meta?.tiers).toEqual([
      { value: "Free Tier", label: "Free Tier" },
      { value: "Gold", label: "Gold" },
    ]);
    // The finish-by-hand card links to the page, so the browser gets its address.
    expect(safeMeta(account.meta!)).toEqual(account.meta);
    await expect(connect("https://subscribestar.adult/me", " , ")).rejects.toThrow("at least one tier");
  });

  it("never publishes by itself", async () => {
    await expect(
      subscribestar.publish({} as Account, { text: "hi", media: [] }, { idempotencyKey: "k", options: {}, log: () => {} }),
    ).rejects.toThrow("finished by hand");
  });
});
