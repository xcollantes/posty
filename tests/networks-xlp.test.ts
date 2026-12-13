import { rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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

describe("x options", () => {
  const bodies = (calls: Call[]) =>
    calls.filter((c) => c.url.endsWith("/2/tweets")).map((c) => JSON.parse(String(c.init.body)));
  const tweet: [RegExp, () => Response] = [/\/2\/tweets$/, () => json({ data: { id: "999" } })];
  const parent = { id: "555", url: "https://x.com/me/status/555" };
  const replyTo = { root: parent, parent };

  it("sends nothing extra for the form's defaults", async () => {
    const { x } = await import("@/lib/networks/x");
    const calls = stubFetch([tweet]);
    const options = { replySettings: "everyone", pollDuration: "1440", subscribersOnly: "false", madeWithAi: "false" };
    await x.publish(acct(), { text: "hi", media: [] }, ctx({ options }));
    expect(bodies(calls)).toEqual([{ text: "hi" }]);
  });

  it("keeps a whole thread for subscribers, but opens polls and communities once", async () => {
    const { x } = await import("@/lib/networks/x");
    const calls = stubFetch([tweet]);
    const options = {
      replySettings: "mentionedUsers",
      subscribersOnly: "true",
      madeWithAi: "true",
      paidPartnership: "true",
      pollChoices: "Red\n Blue ",
      pollDuration: "60",
      community: "https://x.com/i/communities/77",
      placeId: "df51dec6f4ee2b2c",
      messageLink: "https://x.com/messages/compose?recipient_id=1",
    };
    await x.publish(acct(), { text: "one", media: [] }, ctx({ options }));
    await x.publish(acct(), { text: "two", media: [] }, ctx({ options, replyTo }));
    expect(bodies(calls)).toEqual([
      {
        text: "one",
        for_super_followers_only: true,
        paid_partnership: true,
        made_with_ai: true,
        reply_settings: "mentionedUsers",
        poll: { options: ["Red", "Blue"], duration_minutes: 60 },
        community_id: "77",
        geo: { place_id: "df51dec6f4ee2b2c" },
        direct_message_deep_link: "https://x.com/messages/compose?recipient_id=1",
      },
      {
        text: "two",
        for_super_followers_only: true,
        paid_partnership: true,
        reply: { in_reply_to_tweet_id: "555" },
      },
    ]);
  });

  it("shares a community post with followers", async () => {
    const { x } = await import("@/lib/networks/x");
    const calls = stubFetch([tweet]);
    await x.publish(acct(), { text: "hi", media: [] }, ctx({ options: { community: "77", shareWithFollowers: "true" } }));
    expect(bodies(calls)).toEqual([{ text: "hi", community_id: "77", share_with_followers: true }]);
  });

  it("shares a clip", async () => {
    const { x } = await import("@/lib/networks/x");
    const calls = stubFetch([tweet]);
    const options = { clipUrl: "https://x.com/me/status/123?s=20", clipStart: "0", clipEnd: "30" };
    await x.publish(acct(), { text: "hi", media: [] }, ctx({ options }));
    expect(bodies(calls)).toEqual([{ text: "hi", clip: { post_id: "123", start_seconds: 0, end_seconds: 30 } }]);
  });

  it("tags people by username, and labels AI media on any part", async () => {
    const { x } = await import("@/lib/networks/x");
    const file = path.join(os.tmpdir(), `posty-x-${process.pid}.png`);
    await writeFile(file, "png");
    const media = [
      { mediaId: "m", kind: "image" as const, mime: "image/png", path: file, url: "", sizeBytes: 3, width: 1, height: 1, durationSeconds: null, altText: "" },
    ];
    const calls = stubFetch([
      [/\/2\/users\/by\?usernames=Ava%2Cben$/, () => json({ data: [{ id: "2", username: "Ben" }, { id: "1", username: "ava" }] })],
      [/\/media\/upload$/, () => json({ data: { id: "77" } })],
      tweet,
    ]);
    const options = { tagUsers: "@Ava, ben", madeWithAi: "true" };
    await x.publish(acct(), { text: "one", media }, ctx({ options }));
    await x.publish(acct(), { text: "two", media }, ctx({ options, replyTo }));
    await rm(file);
    expect(bodies(calls)).toEqual([
      { text: "one", made_with_ai: true, media: { media_ids: ["77"], tagged_user_ids: ["1", "2"] } },
      { text: "two", made_with_ai: true, media: { media_ids: ["77"] }, reply: { in_reply_to_tweet_id: "555" } },
    ]);
  });

  it("fails before uploading when a tagged person or option is wrong", async () => {
    const { x } = await import("@/lib/networks/x");
    const image = { mediaId: "m", kind: "image" as const, mime: "image/png", path: "/nope", url: "", sizeBytes: 3, width: 1, height: 1, durationSeconds: null, altText: "" };
    let calls = stubFetch([[/\/2\/users\/by\?/, () => json({ data: [{ id: "1", username: "ava" }], errors: [{}] })]]);
    await expect(
      x.publish(acct(), { text: "hi", media: [image] }, ctx({ options: { tagUsers: "ava ghost" } })),
    ).rejects.toThrow("X: no account called @ghost");
    expect(calls).toHaveLength(1);

    calls = stubFetch([]);
    await expect(
      x.publish(acct(), { text: "hi", media: [] }, ctx({ options: { pollChoices: "only one" } })),
    ).rejects.toThrow("X: a poll needs 2 to 4 choices");
    expect(calls).toHaveLength(0);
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
