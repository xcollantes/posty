import { rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { pkceChallenge } from "@/lib/crypto";
import type { MediaItem } from "@/lib/media";
import { fanvue, fanvuePoll } from "@/lib/networks/fanvue";
import { NetworkError } from "@/lib/networks/http";
import type {
  Account,
  OAuthConnect,
  PublishContext,
} from "@/lib/networks/types";

const API = "https://api.fanvue.com/v1";
const BYTES = "fake image bytes";
const file = path.join(os.tmpdir(), `posty-fv-${process.pid}.png`);
const connect = fanvue.connect as OAuthConnect;

beforeAll(async () => {
  fanvuePoll.intervalMs = 1;
  await writeFile(file, BYTES);
});
afterAll(() => rm(file, { force: true }));

vi.mock("@/lib/vault", () => ({
  appCreds: async () => ({ clientId: "fv-id", clientSecret: "fv-secret" }),
}));
afterEach(() => vi.unstubAllGlobals());

type Call = { method: string; url: string; init: RequestInit };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const bodyOf = (call: Call) => JSON.parse(String(call.init.body));
const auth = (call: Call) =>
  new Headers(call.init.headers).get("Authorization");

/** Stub fetch by "METHOD url": first matching route wins; records calls. */
function stubFetch(routes: [RegExp, (call: Call) => Response][]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const call = { method: init.method ?? "GET", url: input, init };
    calls.push(call);
    const route = routes.find(([re]) => re.test(`${call.method} ${input}`));
    if (!route) throw new Error(`Unexpected fetch ${call.method} ${input}`);
    return route[1](call);
  });
  return calls;
}

/** A Fanvue that accepts uploads as media-1, media-2… in parts of 2 bytes. */
function uploads(partSize = 2): [RegExp, (call: Call) => Response][] {
  let n = 0;
  return [
    [
      /POST .*\/media\/uploads$/,
      () => {
        n += 1;
        return json({ mediaUuid: `media-${n}`, uploadId: `2~up${n}`, partSize });
      },
    ],
    [
      /GET .*\/parts\/urls/,
      ({ url }) => {
        const q = new URL(url).searchParams;
        const from = Number(q.get("from"));
        const count = Number(q.get("to")) - from + 1;
        return json({
          parts: Array.from({ length: count }, (_, i) => ({
            partNumber: from + i,
            url: `https://storage.example.com/part?n=${from + i}`,
          })),
        });
      },
    ],
    [
      /PUT https:\/\/storage/,
      ({ url }) =>
        new Response(null, {
          headers: { ETag: `"e${new URL(url).searchParams.get("n")}"` },
        }),
    ],
    [/PATCH .*\/media\/uploads\//, () => json({ status: "processing" })],
  ];
}

const ready: [RegExp, () => Response] = [
  /GET .*\/media\/media-/,
  () => json({ status: "ready" }),
];
const created: [RegExp, () => Response] = [
  /POST .*\/posts$/,
  () => json({ uuid: "post-1" }, 201),
];

const acct: Account = {
  socialAccountId: "sa1",
  workspaceId: "ws1",
  providerAccountId: "u1",
  name: "Ava",
  username: "ava",
  accessToken: "tok",
  refreshToken: "rt",
  expiresAt: null,
  tokenIssuedAt: new Date(),
  meta: {},
};

const image: MediaItem = {
  mediaId: "m1",
  kind: "image",
  mime: "image/png",
  path: file,
  url: "https://media.example.com/media/m1.png",
  sizeBytes: BYTES.length,
  width: 100,
  height: 100,
  durationSeconds: null,
  altText: "",
};

const ctx = (options: Record<string, string> = {}): PublishContext => ({
  idempotencyKey: "k",
  options,
  log: () => {},
});

const failure = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("expected a failure");
    },
    (e: NetworkError) => e,
  );

describe("fanvue publish", () => {
  it("posts text to subscribers unless told otherwise", async () => {
    const calls = stubFetch([created]);

    const res = await fanvue.publish(acct, { text: "hi", media: [] }, ctx());

    expect(res).toEqual({ id: "post-1", url: "https://www.fanvue.com/ava" });
    expect(calls).toHaveLength(1);
    expect(bodyOf(calls[0])).toEqual({ text: "hi", audience: "subscribers" });
    expect(auth(calls[0])).toBe("Bearer tok");
    expect(
      new Headers(calls[0].init.headers).get("X-Fanvue-API-Version"),
    ).toBe("2025-06-26");
  });

  it("uploads every part in order and waits until it's processed", async () => {
    // 16 bytes in parts of 1 needs two signing batches.
    let polls = 0;
    const calls = stubFetch([
      ...uploads(1),
      [
        /GET .*\/media\/media-/,
        () => json({ status: ++polls < 3 ? "processing" : "ready" }),
      ],
      created,
    ]);

    await fanvue.publish(
      acct,
      { text: "", media: [image] },
      ctx({ audience: "followers-and-subscribers" }),
    );

    expect(bodyOf(calls[0])).toMatchObject({
      mediaType: "image",
      sizeBytes: 16,
    });
    expect(
      calls.filter((c) => c.url.includes("/parts/urls")).map((c) => c.url),
    ).toEqual([
      `${API}/media/uploads/2~up1/parts/urls?from=1&to=10`,
      `${API}/media/uploads/2~up1/parts/urls?from=11&to=16`,
    ]);
    const puts = calls.filter((c) => c.method === "PUT");
    const sent = await Promise.all(
      puts.map((c) => (c.init.body as Blob).text()),
    );
    expect(sent.join("")).toBe(BYTES);
    // The signed URL is the credential: the token must not reach storage.
    expect(puts.map(auth)).toEqual(puts.map(() => null));
    const { parts } = bodyOf(calls.find((c) => c.method === "PATCH")!);
    expect(parts).toHaveLength(16);
    expect(parts[15]).toEqual({ PartNumber: 16, ETag: '"e16"' });
    expect(polls).toBe(3);
    expect(bodyOf(calls.at(-1)!)).toEqual({
      audience: "followers-and-subscribers",
      mediaUuids: ["media-1"],
    });
  });

  it("locks the files behind a price, with the first as teaser", async () => {
    const calls = stubFetch([...uploads(), ready, created]);

    await fanvue.publish(
      acct,
      { text: "new set", media: [image, image, image] },
      ctx({ price: "9.99", teaser: "true" }),
    );

    expect(bodyOf(calls.at(-1)!)).toEqual({
      text: "new set",
      audience: "subscribers",
      price: 999,
      mediaPreviewUuid: "media-1",
      mediaUuids: ["media-2", "media-3"],
    });
  });

  it("sends collections, expiry and a text poll with a header", async () => {
    const calls = stubFetch([...uploads(), ready, created]);

    await fanvue.publish(
      acct,
      { text: "vote!", media: [image, image] },
      ctx({
        collections: "c-1,c-2",
        expiresAt: "2099-01-01T10:00:00.000Z",
        pollQuestion: " Which set? ",
        pollType: "text",
        pollAnswers: "🔥 Red\nBlue",
        pollDuration: "3d",
        pollHeader: "true",
      }),
    );

    expect(bodyOf(calls.at(-1)!)).toEqual({
      text: "vote!",
      audience: "subscribers",
      collectionUuids: ["c-1", "c-2"],
      expiresAt: "2099-01-01T10:00:00.000Z",
      mediaUuids: ["media-2"],
      poll: {
        question: "Which set?",
        type: "text",
        duration: "3d",
        heroMediaUuid: "media-1",
        answers: [{ text: "Red", emoji: "🔥" }, { text: "Blue" }],
      },
    });
  });

  it("uses the images as the answers of an image poll", async () => {
    const calls = stubFetch([...uploads(), ready, created]);

    await fanvue.publish(
      acct,
      { text: "", media: [image, image] },
      ctx({ pollQuestion: "Which?", pollType: "image", pollDuration: "open" }),
    );

    expect(bodyOf(calls.at(-1)!)).toEqual({
      audience: "subscribers",
      poll: {
        question: "Which?",
        type: "image",
        duration: null,
        answers: [{ mediaUuid: "media-1" }, { mediaUuid: "media-2" }],
      },
    });
  });

  it("sends no poll when only the form's defaults are set", async () => {
    const calls = stubFetch([created]);
    await fanvue.publish(
      acct,
      { text: "hi", media: [] },
      ctx({ pollType: "text", pollDuration: "24h", collections: "", expiresAt: "" }),
    );
    expect(bodyOf(calls[0])).toEqual({ text: "hi", audience: "subscribers" });
  });

  it("pins the post, and only notes it when pinning fails", async () => {
    const part = { text: "hi", media: [] };
    let calls = stubFetch([created, [/\/pin$/, () => json({ uuid: "post-1" })]]);
    const ok = await fanvue.publish(acct, part, ctx({ pin: "true" }));
    expect(calls.map((c) => c.url)).toEqual([
      `${API}/posts`,
      `${API}/posts/post-1/pin`,
    ]);
    expect(ok.note).toBeUndefined();

    // Throwing here would retry, and post it a second time.
    calls = stubFetch([created, [/\/pin$/, () => json({}, 429)]]);
    const res = await fanvue.publish(acct, part, ctx({ pin: "true" }));
    expect(res.id).toBe("post-1");
    expect(res.note).toContain("Published, but pinning it failed");
  });

  it("refuses a post whose expiry has already passed", async () => {
    const calls = stubFetch([]);
    const err = await failure(
      fanvue.publish(
        acct,
        { text: "hi", media: [] },
        ctx({ expiresAt: "2020-01-01T00:00:00Z" }),
      ),
    );
    expect(err.message).toContain("must expire after it goes out");
    expect(calls).toHaveLength(0);
  });

  it("refuses a bad price or teaser before calling the API", async () => {
    const calls = stubFetch([]);
    const part = { text: "hi", media: [image] };

    const bad: Record<string, string>[] = [
      { price: "9,99" },
      { price: "1" },
      { teaser: "true" },
      { price: "5", teaser: "true" },
    ];
    for (const options of bad) {
      const err = await failure(fanvue.publish(acct, part, ctx(options)));
      expect(err.message).toMatch(/^Fanvue: /);
      expect(err.retryable).toBe(false);
    }
    expect(calls).toHaveLength(0);
  });

  it("doesn't post when a file can't be processed", async () => {
    const calls = stubFetch([
      ...uploads(),
      [
        /GET .*\/media\/media-/,
        () => json({ status: "error", errorReason: "video_too_long" }),
      ],
      created,
    ]);

    const err = await failure(
      fanvue.publish(acct, { text: "hi", media: [image] }, ctx()),
    );

    expect(err.message).toContain("video_too_long");
    expect(calls.some((c) => c.url.endsWith("/posts"))).toBe(false);
  });

  it("retries a failed upload but never an ambiguous post", async () => {
    const down = () => new Response("oops", { status: 500 });
    const part = { text: "hi", media: [image] };

    stubFetch([[/POST .*\/media\/uploads$/, down]]);
    const upload = await failure(fanvue.publish(acct, part, ctx()));
    expect(upload.retryable).toBe(true);

    stubFetch([...uploads(), ready, [/POST .*\/posts$/, down]]);
    const post = await failure(fanvue.publish(acct, part, ctx()));
    expect(post.retryable).toBe(false);
  });
});

describe("fanvue connect", () => {
  const start = {
    workspaceId: "ws1",
    state: "st",
    redirectUri: "https://posty.example/api/connect/fanvue/callback",
    codeVerifier: "verifier",
    data: {},
  };
  const tokens: [RegExp, () => Response] = [
    /POST .*\/oauth2\/token$/,
    () => json({ access_token: "at", refresh_token: "rt2", expires_in: 3600 }),
  ];
  const me = (isCreator: boolean): [RegExp, () => Response] => [
    /GET .*\/users\/me$/,
    () =>
      json({
        uuid: "u1",
        handle: "ava",
        displayName: "Ava",
        avatarUrl: "https://img.example.com/a.png",
        isCreator,
      }),
  ];

  it("asks for the scopes with an S256 PKCE challenge", async () => {
    const u = new URL((await connect.authorize(start, {})).url);

    expect(u.origin + u.pathname).toBe("https://auth.fanvue.com/oauth2/auth");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: "code",
      client_id: "fv-id",
      redirect_uri: start.redirectUri,
      scope:
        "openid offline_access offline read:self read:media write:media read:post write:post",
      state: "st",
      code_challenge: pkceChallenge("verifier"),
      code_challenge_method: "S256",
    });
  });

  it("exchanges the code with Basic auth only", async () => {
    const calls = stubFetch([tokens, me(true)]);

    const [account] = await connect.exchange({ ...start, code: "c0de" });

    expect(auth(calls[0])).toBe(`Basic ${btoa("fv-id:fv-secret")}`);
    const form = new URLSearchParams(String(calls[0].init.body));
    expect(Object.fromEntries(form)).toEqual({
      grant_type: "authorization_code",
      code: "c0de",
      redirect_uri: start.redirectUri,
      code_verifier: "verifier",
    });
    expect(account).toMatchObject({
      providerAccountId: "u1",
      name: "Ava",
      username: "ava",
      accessToken: "at",
      refreshToken: "rt2",
    });
    expect(account.expiresAt).toBeInstanceOf(Date);
  });

  it("refuses an account that isn't a creator", async () => {
    stubFetch([tokens, me(false)]);
    await expect(connect.exchange({ ...start, code: "c" })).rejects.toThrow(
      "isn't a creator account",
    );
  });

  it("returns the rotated refresh token", async () => {
    const calls = stubFetch([tokens]);

    const t = await fanvue.refresh!(acct);

    const form = new URLSearchParams(String(calls[0].init.body));
    expect(form.get("refresh_token")).toBe("rt");
    expect(t).toMatchObject({ accessToken: "at", refreshToken: "rt2" });
  });

  it("asks to reconnect when the refresh token is dead", async () => {
    stubFetch([
      [/\/oauth2\/token$/, () => json({ error: "invalid_grant" }, 400)],
    ]);
    const err = await failure(fanvue.refresh!(acct));
    expect(err.reconnect).toBe(true);
  });
});

describe("fanvue collections", () => {
  it("lists every page", async () => {
    const page = (uuid: string, label: string, nextCursor: string | null) =>
      json({ data: [{ uuid, label, createdAt: null }], nextCursor });
    stubFetch([
      [/\/collections\?.*cursor=more/, () => page("c-2", "Promos", null)],
      [/\/collections\?/, () => page("c-1", "Backstage", "more")],
    ]);
    expect(await fanvue.refreshMeta!(acct)).toEqual({
      collections: [
        { value: "c-1", label: "Backstage" },
        { value: "c-2", label: "Promos" },
      ],
    });
  });
});

describe("fanvue after posting", () => {
  it("comments on the post", async () => {
    const calls = stubFetch([[/\/comments$/, () => json({ uuid: "c1" }, 201)]]);

    await fanvue.firstComment!(acct, { id: "post-1", url: "" }, "first!");

    expect(calls[0].url).toBe(`${API}/posts/post-1/comments`);
    expect(bodyOf(calls[0])).toEqual({ text: "first!" });
  });

  it("reads likes and comments", async () => {
    stubFetch([
      [/\/posts\/post-1$/, () => json({ likesCount: 3, commentsCount: 0 })],
    ]);
    expect(await fanvue.metrics!(acct, "post-1")).toEqual({
      likes: 3,
      comments: 0,
    });
  });
});
