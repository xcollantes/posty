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
import { deviantart } from "@/lib/networks/deviantart";
import { NetworkError } from "@/lib/networks/http";
import type {
  Account,
  OAuthConnect,
  PublishContext,
} from "@/lib/networks/types";

const API = "https://www.deviantart.com/api/v1/oauth2";
const file = path.join(os.tmpdir(), `posty-da-${process.pid}.png`);
const connect = deviantart.connect as OAuthConnect;

beforeAll(async () => {
  Object.assign(process.env, {
    PUBLIC_MEDIA_URL: "https://media.example.com",
    MEDIA_DIR: os.tmpdir(),
  });
  await writeFile(file, "fake image bytes");
});
afterAll(() => rm(file, { force: true }));

vi.mock("@/lib/vault", () => ({
  appCreds: async () => ({ clientId: "da-id", clientSecret: "da-secret" }),
  decryptFor: async (_ws: string, aad: string, stored: string) => {
    expect([aad, stored]).toEqual(["token:deviantart:123:web-session", "sealed"]);
    return '[{"name":"auth"}]';
  },
  tokenAad: (...parts: string[]) => ["token", ...parts].join(":"),
}));
const saveUpload = vi.hoisted(() => vi.fn(async () => ({ fileName: "shot.jpg" })));
vi.mock("@/lib/media", () => ({ saveUpload }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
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

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });

const submitted = () => json({ status: "success", itemid: 42 });
const published = () =>
  json({
    status: "success",
    url: "https://www.deviantart.com/me/art/my-art-1",
    deviationid: "DEV-1",
  });

const acct: Account = {
  socialAccountId: "sa1",
  workspaceId: "ws1",
  providerAccountId: "123",
  name: "me",
  username: "me",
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
  sizeBytes: 16,
  width: 100,
  height: 100,
  durationSeconds: null,
  altText: "",
};

const ctx = (options: Record<string, string> = {}): PublishContext => ({
  idempotencyKey: "k",
  options: { title: "My art", ...options },
  log: () => {},
});

const choice = (value: string) => ({ value, label: value });
const folder = (folderid: string, name: string, over: object = {}) => ({
  folderid,
  parent: null,
  name,
  ...over,
});
const part = { text: "About this piece", media: [image] };
const formOf = (call: Call) => new URLSearchParams(String(call.init.body));

describe("deviantart publish", () => {
  it("uploads to Sta.sh, then publishes the item", async () => {
    const calls = stubFetch([
      [/\/stash\/submit$/, submitted],
      [/\/stash\/publish$/, published],
    ]);

    const res = await deviantart.publish(
      acct,
      part,
      ctx({ tags: "#art, my_tag" }),
    );

    expect(res).toEqual({
      id: "DEV-1",
      url: "https://www.deviantart.com/me/art/my-art-1",
    });
    expect(calls.map((c) => c.url)).toEqual([
      `${API}/stash/submit`,
      `${API}/stash/publish`,
    ]);

    const upload = calls[0].init.body as FormData;
    expect(upload.get("title")).toBe("My art");
    expect(upload.get("artist_comments")).toBe("About this piece");
    expect(upload.getAll("tags[]")).toEqual(["art", "my_tag"]);
    const sent = upload.get("file") as File;
    expect(sent.name).toBe(path.basename(file));
    expect(sent.type).toBe("image/png");

    expect(Object.fromEntries(formOf(calls[1]))).toEqual({
      itemid: "42",
      is_mature: "false",
      agree_submission: "1",
      agree_tos: "1",
    });
    for (const call of calls) {
      expect(new Headers(call.init.headers).get("Authorization")).toBe(
        "Bearer tok",
      );
    }
  });

  it.each([
    ["one\n\ntwo", "one\n\u00a0\ntwo"],
    ["one\n\n\ntwo\nthree", "one\n\u00a0\n\u00a0\ntwo\nthree"],
    ["one\n  \ntwo", "one\n\u00a0\ntwo"],
    ["one\r\n\r\ntwo", "one\r\n\u00a0\ntwo"],
    ["\none\n\n", "one"],
    ["", ""],
  ])("leaves no empty line in the description: %j", async (text, sent) => {
    const calls = stubFetch([
      [/\/stash\/submit$/, submitted],
      [/\/stash\/publish$/, published],
    ]);

    await deviantart.publish(acct, { ...part, text }, ctx());

    const upload = calls[0].init.body as FormData;
    expect(upload.get("artist_comments")).toBe(sent);
  });

  it("sends the mature level and AI label when set", async () => {
    const calls = stubFetch([
      [/\/stash\/submit$/, submitted],
      [/\/stash\/publish$/, published],
    ]);

    await deviantart.publish(
      acct,
      part,
      ctx({ mature: "strict", aiGenerated: "true" }),
    );

    const form = formOf(calls[1]);
    expect(form.get("is_mature")).toBe("true");
    expect(form.get("mature_level")).toBe("strict");
    expect(form.get("is_ai_generated")).toBe("true");
  });

  it("sends every option", async () => {
    const calls = stubFetch([
      [
        /\/user\/whois$/,
        () =>
          json({
            results: [
              { userid: "G-1", username: "OC-Club", type: "group" },
              { userid: "G-2", username: "Artists", type: "group" },
            ],
          }),
      ],
      [
        /\/gallery\/folders\?username=oc-club/,
        () => json({ results: [folder("GF-1", "Featured")], has_more: false }),
      ],
      [
        /\/gallery\/folders\?username=Artists/,
        () => json({ results: [folder("GF-2", "New / Old")], has_more: false }),
      ],
      [/\/stash\/submit$/, submitted],
      [/\/stash\/publish$/, published],
    ]);

    await deviantart.publish(
      { ...acct, meta: { galleries: [choice("F1"), choice("F2")] } },
      part,
      ctx({
        audience: "everyone",
        mature: "moderate",
        matureReasons: "nudity,gore",
        noAi: "true",
        character: "Ava, Ben",
        object: "Sword",
        model: "someone",
        artist: "Hokusai",
        location: "Kyoto",
        galleries: "F1,F2",
        feature: "false",
        groups: "oc-club / featured\nArtists / New / Old",
        size: "6",
        watermark: "true",
        allowComments: "false",
        allowDownload: "true",
        license: "by-nc-sa",
        originalUrl: "https://example.com/art",
      }),
    );

    const upload = calls.at(-2)!.init.body as FormData;
    expect(upload.get("original_url")).toBe("https://example.com/art");
    expect(upload.get("noai")).toBe("true");

    expect([...formOf(calls.at(-1)!)]).toEqual([
      ["itemid", "42"],
      ["is_mature", "true"],
      ["mature_level", "moderate"],
      ["mature_classification[]", "nudity"],
      ["mature_classification[]", "gore"],
      ["noai", "true"],
      ["subject_tags[]", "Ava"],
      ["subject_tag_types[]", "4"],
      ["subject_tags[]", "Ben"],
      ["subject_tag_types[]", "4"],
      ["subject_tags[]", "Sword"],
      ["subject_tag_types[]", "3"],
      ["subject_tags[]", "someone"],
      ["subject_tag_types[]", "1"],
      ["subject_tags[]", "Hokusai"],
      ["subject_tag_types[]", "5"],
      ["location_tag", "Kyoto"],
      ["galleryids[]", "F1"],
      ["galleryids[]", "F2"],
      ["feature", "false"],
      ["groups[]", "G-1"],
      ["group_folders[]", "GF-1"],
      ["groups[]", "G-2"],
      ["group_folders[]", "GF-2"],
      ["display_resolution", "6"],
      ["add_watermark", "true"],
      ["allow_comments", "false"],
      ["allow_free_download", "true"],
      ["license_options[creative_commons]", "true"],
      ["license_options[commercial]", "false"],
      ["license_options[modify]", "share"],
      ["agree_submission", "1"],
      ["agree_tos", "1"],
    ]);
  });

  it("maps each Creative Commons license", async () => {
    const terms: Record<string, string[]> = {
      none: [],
      by: ["true", "true", "yes"],
      "by-sa": ["true", "true", "share"],
      "by-nd": ["true", "true", "no"],
      "by-nc": ["true", "false", "yes"],
      "by-nc-nd": ["true", "false", "no"],
    };
    for (const [license, expected] of Object.entries(terms)) {
      const calls = stubFetch([
        [/\/stash\/submit$/, submitted],
        [/\/stash\/publish$/, published],
      ]);
      await deviantart.publish(acct, part, ctx({ license }));
      const sent = [...formOf(calls[1])]
        .filter(([k]) => k.startsWith("license_options"))
        .map(([, v]) => v);
      expect(sent, license).toEqual(expected);
    }
  });

  it("saves a private draft for subscribers and never publishes it", async () => {
    const calls = stubFetch([[/\/stash\/submit$/, submitted]]);
    const tiers = [
      { value: "T1", label: "Gold ($5)" },
      { value: "T2", label: "Silver ($2)" },
    ];

    const res = await deviantart.publish(
      { ...acct, meta: { tiers } },
      part,
      ctx({ audience: "subscribers", tiers: "T1,T2", aiGenerated: "true" }),
    );

    expect(calls.map((c) => c.url)).toEqual([`${API}/stash/submit`]);
    const upload = calls[0].init.body as FormData;
    expect(upload.get("is_ai_generated")).toBe("true");
    expect(res.id).toBe("stash:42");
    expect(res.url).toBe("https://www.deviantart.com/studio");
    expect(res.note).toContain("Not public yet");
    expect(res.note).toContain("Gold ($5), Silver ($2)");
  });

  describe("with a saved session", () => {
    const helped: Account = {
      ...acct,
      meta: { tiers: [{ value: "T1", label: "Gold ($5)" }], webSessionEnc: "sealed" },
    };
    const options = { audience: "subscribers", tiers: "T1", mature: "strict", matureReasons: "nudity" };
    const post = (reply: () => Response, over = {}) => {
      vi.stubEnv("BROWSER_URL", "http://browser:3000");
      const calls = stubFetch([
        [/\/stash\/submit$/, submitted],
        [/^http:\/\/browser:3000\/tier-post$/, reply],
      ]);
      return { calls, res: deviantart.publish(helped, part, ctx({ ...options, ...over })) };
    };

    it("has the browser helper submit the draft to the tiers", async () => {
      const url = "https://www.deviantart.com/me/art/my-art-1";
      const { calls, res } = post(() => json({ ok: true, url }));
      expect(await res).toEqual({ id: `web:${url}`, url });
      expect(JSON.parse(String(calls[1].init.body))).toEqual({
        itemid: 42,
        title: "My art",
        tiers: ["Gold"],
        mature: "strict",
        reasons: ["nudity"],
        cookies: [{ name: "auth" }],
      });
      expect(await deviantart.metrics!(helped, `web:${url}`)).toEqual({});
    });

    it("fails without retrying when the helper stops", async () => {
      const { res } = post(() =>
        json({ ok: false, reason: "the form looked wrong", submitted: false, screenshot: "aGk=" }),
      );
      const err = (await res.catch((e) => e)) as NetworkError;
      expect(err.message).toContain("private Sta.sh draft, but the form looked wrong");
      expect(err.message).toContain("A screenshot is in the media library.");
      expect(err.message).not.toContain("shot.jpg");
      expect(err.retryable).toBe(false);
    });

    it("says to check DeviantArt when it may have gone out", async () => {
      for (const reply of [
        () => json({ ok: false, reason: "no answer", submitted: true }),
        () => new Response("down", { status: 503 }),
      ]) {
        const err = (await post(reply).res.catch((e) => e)) as NetworkError;
        expect(err.message).toContain("may have gone out");
        expect(err.retryable).toBe(false);
      }
    });

    it("leaves a draft when the helper can't set an option", async () => {
      const { calls, res } = post(() => json({}), { license: "by", watermark: "true" });
      expect((await res).note).toContain("can't set these for tier posts: watermark, license");
      expect(calls).toHaveLength(1);
    });
  });

  it("refuses options that could make the wrong post public", async () => {
    const calls = stubFetch([]);
    const bad: Record<string, string>[] = [
      { tiers: "T1" },
      { audience: "subscriber", tiers: "T1" },
      { audience: "Subscribers" },
      { galleries: "PREMIUM" },
      { mature: "very" },
    ];
    for (const options of bad) {
      await expect(
        deviantart.publish(acct, part, ctx(options)),
      ).rejects.toThrow(/^DeviantArt: /);
    }
    expect(calls).toHaveLength(0);
  });

  it("finds groups and their folders before uploading anything", async () => {
    let calls = stubFetch([
      [/\/user\/whois$/, () => json({ results: [] })],
    ]);
    await expect(
      deviantart.publish(acct, part, ctx({ groups: "Nope / Featured" })),
    ).rejects.toThrow('DeviantArt: no group called "Nope"');
    expect(calls).toHaveLength(1);

    calls = stubFetch([
      [
        /\/user\/whois$/,
        () => json({ results: [{ userid: "G-1", username: "OC-Club" }] }),
      ],
      [
        /\/gallery\/folders\?/,
        () => json({ results: [folder("GF-1", "Featured")], has_more: false }),
      ],
    ]);
    await expect(
      deviantart.publish(acct, part, ctx({ groups: "OC-Club / Nope" })),
    ).rejects.toThrow('DeviantArt: OC-Club has no folder called "Nope"');
    expect(calls.some((c) => c.url.includes("/stash/"))).toBe(false);
  });

  it("stops when an upload reports an error with HTTP 200", async () => {
    const calls = stubFetch([
      [
        /\/stash\/submit$/,
        () =>
          json({
            status: "error",
            error: "invalid_request",
            error_description: "Upload too large",
          }),
      ],
      [/\/stash\/publish$/, published],
    ]);

    await expect(deviantart.publish(acct, part, ctx())).rejects.toThrow(
      "Upload too large",
    );
    expect(calls).toHaveLength(1);
  });

  it("needs an image and a title before calling the API", async () => {
    const calls = stubFetch([]);

    await expect(
      deviantart.publish(acct, { text: "hi", media: [] }, ctx()),
    ).rejects.toThrow("DeviantArt needs an image");
    await expect(
      deviantart.publish(acct, part, ctx({ title: "  " })),
    ).rejects.toThrow("DeviantArt needs a title");
    expect(calls).toHaveLength(0);
  });

  it("retries a failed upload but never an ambiguous publish", async () => {
    const down = () => new Response("oops", { status: 500 });

    stubFetch([[/\/stash\/submit$/, down]]);
    const upload = await deviantart
      .publish(acct, part, ctx())
      .catch((e: NetworkError) => e);
    expect((upload as NetworkError).retryable).toBe(true);

    stubFetch([
      [/\/stash\/submit$/, submitted],
      [/\/stash\/publish$/, down],
    ]);
    const publish = await deviantart
      .publish(acct, part, ctx())
      .catch((e: NetworkError) => e);
    expect((publish as NetworkError).retryable).toBe(false);
  });
});

describe("deviantart connect", () => {
  const start = {
    workspaceId: "ws1",
    state: "st",
    redirectUri: "https://posty.example/api/connect/deviantart/callback",
    codeVerifier: "verifier",
    data: {},
  };

  it("asks for the scopes with an S256 PKCE challenge", async () => {
    const { url } = await connect.authorize(start, {});
    const u = new URL(url);

    expect(u.origin + u.pathname).toBe(
      "https://www.deviantart.com/oauth2/authorize",
    );
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: "code",
      client_id: "da-id",
      redirect_uri: start.redirectUri,
      scope: "basic user browse stash publish",
      state: "st",
      code_challenge: pkceChallenge("verifier"),
      code_challenge_method: "S256",
    });
  });

  it("exchanges the code and reads the account", async () => {
    const calls = stubFetch([
      [
        /\/oauth2\/token$/,
        () =>
          json({
            status: "success",
            access_token: "at",
            refresh_token: "rt2",
            expires_in: 3600,
          }),
      ],
      [
        /\/user\/whoami$/,
        () =>
          json({
            userid: "U-1",
            username: "artist",
            usericon: "https://a.deviantart.net/icon.png",
            type: "regular",
          }),
      ],
    ]);

    const [account] = await connect.exchange({ ...start, code: "c0de" });

    expect(Object.fromEntries(formOf(calls[0]))).toEqual({
      grant_type: "authorization_code",
      code: "c0de",
      redirect_uri: start.redirectUri,
      code_verifier: "verifier",
      client_id: "da-id",
      client_secret: "da-secret",
    });
    expect(account).toMatchObject({
      providerAccountId: "U-1",
      name: "artist",
      username: "artist",
      avatarUrl: "https://a.deviantart.net/icon.png",
      accessToken: "at",
      refreshToken: "rt2",
    });
    expect(account.expiresAt).toBeInstanceOf(Date);
  });

  it("refreshes with the stored refresh token", async () => {
    const calls = stubFetch([
      [
        /\/oauth2\/token$/,
        () => json({ access_token: "at2", expires_in: 3600 }),
      ],
    ]);

    const tokens = await deviantart.refresh!(acct);

    const form = formOf(calls[0]);
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe("rt");
    expect(tokens.accessToken).toBe("at2");
    expect(tokens.refreshToken).toBeUndefined();
  });
});

describe("deviantart folders and tiers", () => {
  it("lists folders and active tiers, without premium folders", async () => {
    const premium = { type: "paid", has_access: true, gallery_id: "9" };
    const calls = stubFetch([
      [
        /\/gallery\/folders\?.*offset=0/,
        () =>
          json({
            results: [
              folder("F1", "Sketches", {
                subfolders: [folder("F2", "2026", { parent: "F1" })],
              }),
              folder("P1", "Paid", {
                premium_folder_data: premium,
                subfolders: [folder("P2", "Inside paid", { parent: "P1" })],
              }),
            ],
            has_more: true,
            next_offset: 50,
          }),
      ],
      [
        /\/gallery\/folders\?.*offset=50/,
        () =>
          json({
            results: [
              folder("F3", "Fan art"),
              folder("F2", "2026", { parent: "F1" }),
            ],
            has_more: false,
            next_offset: null,
          }),
      ],
      [
        /\/user\/tiers\/me$/,
        () =>
          json({
            results: [
              {
                deviationid: "T1",
                title: "Gold",
                tier: { state: "active", dollar_price: "5.00" },
              },
              { deviationid: "T2", title: "Old", tier: { state: "deleted" } },
              { deviationid: "T3", title: "Free", tier: {} },
            ],
          }),
      ],
    ]);

    expect(await deviantart.refreshMeta!(acct)).toEqual({
      galleries: [
        { value: "F1", label: "Sketches" },
        { value: "F2", label: "Sketches / 2026" },
        { value: "F3", label: "Fan art" },
      ],
      tiers: [
        { value: "T1", label: "Gold ($5.00)" },
        { value: "T3", label: "Free" },
      ],
    });
    expect(
      new Headers(calls[0].init.headers).get("Authorization"),
    ).toBe("Bearer tok");
  });

  it("still lists folders when the account has no tiers", async () => {
    stubFetch([
      [
        /\/gallery\/folders\?/,
        () => json({ results: [folder("F1", "Sketches")], has_more: false }),
      ],
      [/\/user\/tiers\//, () => json({ error: "nope" }, { status: 400 })],
    ]);
    expect(await deviantart.refreshMeta!(acct)).toEqual({
      galleries: [{ value: "F1", label: "Sketches" }],
      tiers: [],
    });
  });
});

describe("deviantart metrics", () => {
  it("has none for a draft that isn't a deviation yet", async () => {
    const calls = stubFetch([]);
    expect(await deviantart.metrics!(acct, "stash:42")).toEqual({});
    expect(calls).toHaveLength(0);
  });

  it("maps deviation stats", async () => {
    const calls = stubFetch([
      [
        /\/deviation\/metadata\?/,
        () =>
          json({
            metadata: [
              {
                deviationid: "DEV-1",
                stats: { views: 10, favourites: 3, comments: 2, downloads: 1 },
              },
            ],
          }),
      ],
    ]);

    const metrics = await deviantart.metrics!(acct, "DEV-1");

    expect(metrics).toEqual({ views: 10, likes: 3, comments: 2 });
    const u = new URL(calls[0].url);
    expect(u.searchParams.getAll("deviationids[]")).toEqual(["DEV-1"]);
    expect(u.searchParams.get("ext_stats")).toBe("true");
  });
});
