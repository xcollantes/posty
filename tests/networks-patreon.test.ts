import { afterEach, describe, expect, it, vi } from "vitest";
import { NetworkError } from "@/lib/networks/http";
import { patreon } from "@/lib/networks/patreon";
import type { Account, OAuthConnect } from "@/lib/networks/types";

const connect = patreon.connect as OAuthConnect;

vi.mock("@/lib/vault", () => ({
  appCreds: async () => ({ clientId: "pt-id", clientSecret: "pt-secret" }),
}));
afterEach(() => vi.unstubAllGlobals());

type Call = { method: string; url: string; init: RequestInit };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

/** Stub fetch by "METHOD url": first matching route wins; records calls. */
function stubFetch(routes: [RegExp, () => Response][]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const call = { method: init.method ?? "GET", url: input, init };
    calls.push(call);
    const route = routes.find(([re]) => re.test(`${call.method} ${input}`));
    if (!route) throw new Error(`Unexpected fetch ${call.method} ${input}`);
    return route[1]();
  });
  return calls;
}

const start = {
  workspaceId: "w1",
  state: "st",
  redirectUri: "https://posty.example.com/api/connect/patreon/callback",
  codeVerifier: "verifier",
  data: {},
};

const tokens = {
  access_token: "new-access",
  refresh_token: "new-refresh",
  expires_in: 2_678_400,
};
const TOKEN: [RegExp, () => Response] = [
  /POST https:\/\/www\.patreon\.com\/api\/oauth2\/token$/,
  () => json(tokens),
];

const tier = (
  id: string,
  title: string,
  amount_cents: number,
  published = true,
) => ({ type: "tier", id, attributes: { title, amount_cents, published } });
const page = (id: string, name: string, tierIds: string[]) => ({
  type: "campaign",
  id,
  attributes: {
    name,
    vanity: name.toLowerCase(),
    image_small_url: `https://img.example.com/${id}.png`,
  },
  relationships: {
    tiers: { data: tierIds.map((t) => ({ type: "tier", id: t })) },
  },
});
const CAMPAIGNS: [RegExp, () => Response] = [
  /GET https:\/\/www\.patreon\.com\/api\/oauth2\/v2\/campaigns\?/,
  () =>
    json({
      data: [page("c1", "Art", ["t1", "t2", "t3"]), page("c2", "Music", [])],
      included: [
        tier("t2", "Gold", 1000),
        tier("t1", "Silver", 500),
        tier("t3", "Old", 100, false),
      ],
    }),
];

const account = {
  workspaceId: "w1",
  providerAccountId: "c1",
  accessToken: "access",
  refreshToken: "old-refresh",
} as Account;

describe("patreon", () => {
  it("asks only to read the creator's pages and tiers", async () => {
    const { url } = await connect.authorize(start, {});
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://www.patreon.com/oauth2/authorize");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: "code",
      client_id: "pt-id",
      redirect_uri: start.redirectUri,
      scope: "campaigns",
      state: "st",
    });
  });

  it("connects each page with its published tiers, cheapest first", async () => {
    const calls = stubFetch([TOKEN, CAMPAIGNS]);
    const accounts = await connect.exchange({ ...start, code: "abc" });
    expect(accounts).toMatchObject([
      {
        providerAccountId: "c1",
        name: "Art",
        username: "art",
        avatarUrl: "https://img.example.com/c1.png",
        accessToken: "new-access",
        refreshToken: "new-refresh",
        meta: {
          tiers: [
            { value: "t1", label: "Silver ($5.00)" },
            { value: "t2", label: "Gold ($10.00)" },
          ],
        },
      },
      { providerAccountId: "c2", name: "Music", meta: { tiers: [] } },
    ]);
    expect(Object.fromEntries(new URLSearchParams(String(calls[0].init.body)))).toEqual({
      grant_type: "authorization_code",
      code: "abc",
      client_id: "pt-id",
      client_secret: "pt-secret",
      redirect_uri: start.redirectUri,
    });
    // Patreon may answer 403 to calls that don't name the app.
    for (const call of calls) {
      expect(new Headers(call.init.headers).get("User-Agent")).toBe("Posty");
    }
  });

  it("explains when the login has no creator page", async () => {
    stubFetch([TOKEN, [/GET .*\/campaigns/, () => json({ data: [] })]]);
    await expect(connect.exchange({ ...start, code: "abc" })).rejects.toThrow(
      "This Patreon login has no creator page",
    );
  });

  it("keeps the new refresh token", async () => {
    const calls = stubFetch([TOKEN]);
    expect(await patreon.refresh!(account)).toMatchObject({
      accessToken: "new-access",
      refreshToken: "new-refresh",
    });
    expect(String(calls[0].init.body)).toContain("refresh_token=old-refresh");
  });

  it("asks to reconnect when the login has lapsed", async () => {
    stubFetch([[/POST .*\/token$/, () => json({ error: "invalid_grant" }, 400)]]);
    const err = await patreon.refresh!(account).catch((e) => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect(err.reconnect).toBe(true);
  });

  it("reloads the tiers of its own page only", async () => {
    stubFetch([CAMPAIGNS]);
    expect(await patreon.refreshMeta!(account)).toEqual({
      tiers: [
        { value: "t1", label: "Silver ($5.00)" },
        { value: "t2", label: "Gold ($10.00)" },
      ],
    });
  });

  it("never posts by itself", async () => {
    const calls = stubFetch([]);
    await expect(
      patreon.publish(
        account,
        { text: "hi", media: [] },
        { idempotencyKey: "k", options: {}, log: () => {} },
      ),
    ).rejects.toThrow("finished by hand");
    expect(calls).toEqual([]);
  });
});
