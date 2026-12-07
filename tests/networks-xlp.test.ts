import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Account, OAuthConnect, PublishContext } from "@/lib/networks/types";

// Two workspaces, each with its own apps; ws-a's Pinterest app is on trial access.
const workspaceCreds = vi.hoisted((): Record<string, Record<string, unknown>> => ({
  "ws-a": {
    x: { clientId: "x-app-a", clientSecret: "xs-a" },
    pinterest: { clientId: "pid", clientSecret: "psecret", sandbox: true },
  },
  "ws-b": {
    x: { clientId: "x-app-b", clientSecret: "xs-b" },
    pinterest: { clientId: "pid", clientSecret: "psecret", sandbox: false },
  },
}));
vi.mock("@/lib/vault", () => ({
  appCreds: async (workspaceId: string, network: string) => workspaceCreds[workspaceId][network],
}));

beforeAll(() => {
  Object.assign(process.env, {
    PUBLIC_MEDIA_URL: "https://media.example.com",
    MEDIA_DIR: "/tmp/posty-test-media",
  });
});

type Call = { url: string; init: RequestInit };

/** Stub fetch: first matching [pattern, responder] wins; records calls. */
function stubFetch(routes: [RegExp, () => Response][]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    calls.push({ url: input, init });
    const route = routes.find(([re]) => re.test(input));
    if (!route) throw new Error(`Unexpected fetch ${input}`);
    return route[1]();
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const acct = (over: Partial<Account> = {}): Account => ({
  socialAccountId: "sa1",
  workspaceId: "ws-b",
  providerAccountId: "123",
  name: "Me",
  username: "me",
  accessToken: "tok",
  refreshToken: "rt",
  expiresAt: null,
  tokenIssuedAt: new Date(),
  meta: {},
  ...over,
});

const ctx = (over: Partial<PublishContext> = {}): PublishContext => ({
  idempotencyKey: "k",
  options: {},
  log: () => {},
  ...over,
});

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" }, ...init });

describe("escapeLittleText", () => {
  it("escapes reserved characters and keeps hashtags", async () => {
    const { escapeLittleText } = await import("@/lib/networks/linkedin");
    expect(escapeLittleText("Hello (world) my_name #launch")).toBe("Hello \\(world\\) my\\_name #launch");
    expect(escapeLittleText("#first # lone C# a\\b @me")).toBe("#first \\# lone C\\# a\\\\b \\@me");
  });
});

describe("x", () => {
  it("connects with the app of the workspace that started it", async () => {
    const { x } = await import("@/lib/networks/x");
    const connect = x.connect as OAuthConnect;
    const start = { state: "s", redirectUri: "https://posty.test/cb", codeVerifier: "v", data: {} };
    const clientId = async (workspaceId: string) =>
      new URL((await connect.authorize({ ...start, workspaceId }, {})).url).searchParams.get("client_id");
    expect(await clientId("ws-a")).toBe("x-app-a");
    expect(await clientId("ws-b")).toBe("x-app-b");
  });

  it("posts a reply to the parent part", async () => {
    const { x } = await import("@/lib/networks/x");
    const calls = stubFetch([[/\/2\/tweets$/, () => json({ data: { id: "999" } })]]);
    const parent = { id: "555", url: "https://x.com/me/status/555" };
    const res = await x.publish(acct(), { text: "part 2", media: [] }, ctx({ replyTo: { root: parent, parent } }));
    expect(res).toEqual({ id: "999", url: "https://x.com/me/status/999" });
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toEqual({ text: "part 2", reply: { in_reply_to_tweet_id: "555" } });
    expect(new Headers(calls[0].init.headers).get("Authorization")).toBe("Bearer tok");
  });
});

describe("linkedin", () => {
  it("reads the post urn from x-restli-id", async () => {
    const { linkedin } = await import("@/lib/networks/linkedin");
    const urn = "urn:li:share:7000";
    const calls = stubFetch([[/\/rest\/posts$/, () => new Response(null, { status: 201, headers: { "x-restli-id": urn } })]]);
    const res = await linkedin.publish(acct({ providerAccountId: "abc" }), { text: "Hi (there)", media: [] }, ctx());
    expect(res).toEqual({ id: urn, url: `https://www.linkedin.com/feed/update/${urn}/` });
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.author).toBe("urn:li:person:abc");
    expect(body.commentary).toBe("Hi \\(there\\)");
    expect(new Headers(calls[0].init.headers).get("LinkedIn-Version")).toBe("202610");
  });
});

describe("pinterest", () => {
  it("requires a board", async () => {
    const { pinterest } = await import("@/lib/networks/pinterest");
    const calls = stubFetch([]);
    await expect(pinterest.publish(acct(), { text: "pin", media: [] }, ctx())).rejects.toThrow("Choose a Pinterest board");
    expect(calls).toHaveLength(0);
  });

  it("uses the sandbox API when the workspace's app is on trial access", async () => {
    const { pinterest } = await import("@/lib/networks/pinterest");
    const calls = stubFetch([[/\/pins$/, () => json({ id: "9" })]]);
    const pin = async (workspaceId: string) => {
      const part = { text: "pin", media: [] };
      await pinterest.publish(acct({ workspaceId }), part, ctx({ options: { boardId: "b1" } }));
      return calls.at(-1)!.url;
    };
    expect(await pin("ws-a")).toBe("https://api-sandbox.pinterest.com/v5/pins");
    expect(await pin("ws-b")).toBe("https://api.pinterest.com/v5/pins");
  });
});
