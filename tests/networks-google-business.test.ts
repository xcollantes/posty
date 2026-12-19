import { mkdtempSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asJpeg, type MediaItem } from "@/lib/media";
import { validatePart } from "@/lib/networks/catalog";
import { googlebusiness } from "@/lib/networks/googlebusiness";
import type { Account, OAuthConnect } from "@/lib/networks/types";

const dir = mkdtempSync(path.join(tmpdir(), "posty-gbp-"));
Object.assign(process.env, { PUBLIC_MEDIA_URL: "https://media.example", MEDIA_DIR: dir });

vi.mock("@/lib/vault", () => ({
  appCreds: async (_ws: string, network: string) => ({ clientId: `${network}-id`, clientSecret: "secret" }),
  getCredential: async () => null,
}));

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
let routes: [RegExp, unknown, number?][] = [];
beforeEach(() => {
  calls = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const route = routes.find(([re]) => re.test(url));
    if (!route) throw new Error(`Unexpected fetch ${url}`);
    return Response.json(route[1], { status: route[2] ?? 200 });
  });
});

const connect = googlebusiness.connect as OAuthConnect;
const start = { workspaceId: "ws", state: "s", redirectUri: "https://posty.example/cb", codeVerifier: "v", data: {} };
const TOKEN: [RegExp, unknown] = [/oauth2\.googleapis\.com\/token/, { access_token: "at", refresh_token: "rt", expires_in: 3600 }];
const acct = {
  workspaceId: "ws",
  accessToken: "at",
  refreshToken: "rt",
  meta: { parent: "accounts/1/locations/7", languageCode: "en" },
} as unknown as Account;
const publish = (text: string, media: MediaItem[] = [], options: Record<string, string> = {}) =>
  googlebusiness.publish(acct, { text, media }, { idempotencyKey: "k", options, log: () => {} });
const sent = () => JSON.parse(calls.at(-1)!.init.body as string);
const POST: [RegExp, unknown] = [/\/localPosts$/, { name: "accounts/1/locations/7/localPosts/9", state: "LIVE", searchUrl: "https://g.example/9" }];

describe("connecting", () => {
  it("asks for this network's own app and scope", async () => {
    const u = new URL((await connect.authorize(start, {})).url);
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: "googlebusiness-id",
      scope: "https://www.googleapis.com/auth/business.manage",
      access_type: "offline",
      state: "s",
    });
  });

  it("adds each location once, from every page and account", async () => {
    const loc = (id: number, rest = {}) => ({ name: `locations/${id}`, title: "Cafe", languageCode: "en", ...rest });
    routes = [
      TOKEN,
      [/\/v1\/accounts\?.*pageToken=p2/, { accounts: [{ name: "accounts/2" }] }],
      [/\/v1\/accounts\?/, { accounts: [{ name: "accounts/1" }], nextPageToken: "p2" }],
      [/accounts\/1\/locations/, { locations: [loc(7, { storefrontAddress: { addressLines: ["1 Main St"], locality: "Oakland" } })] }],
      [/accounts\/2\/locations/, { locations: [loc(7), loc(8, { storeCode: "S8" })] }],
    ];
    expect(await connect.exchange({ ...start, code: "c" })).toMatchObject([
      { providerAccountId: "7", name: "Cafe", username: "1 Main St, Oakland", refreshToken: "rt", meta: { parent: "accounts/1/locations/7" } },
      { providerAccountId: "8", username: "S8", accessToken: "at", meta: { parent: "accounts/2/locations/8", languageCode: "en" } },
    ]);
  });

  it("says what to check when Google refuses, and when there are no locations", async () => {
    routes = [TOKEN, [/\/v1\/accounts/, { error: { message: "Quota exceeded" } }, 429]];
    await expect(connect.exchange({ ...start, code: "c" })).rejects.toThrow(/approved your project.*Quota exceeded/);
    routes = [TOKEN, [/\/v1\/accounts/, {}]];
    await expect(connect.exchange({ ...start, code: "c" })).rejects.toThrow(/doesn't manage any/);
  });

  it("asks for a new login when Google revoked this one", async () => {
    routes = [[/token/, { error: "invalid_grant" }, 400]];
    await expect(googlebusiness.refresh!(acct)).rejects.toMatchObject({
      reconnect: true,
      message: "Google revoked the Google Business Profile login; reconnect the account",
    });
  });
});

describe("publishing", () => {
  it("sends text, and a button with its link", async () => {
    routes = [POST];
    expect(await publish("Open late")).toEqual({ id: "accounts/1/locations/7/localPosts/9", url: "https://g.example/9", note: undefined });
    expect(calls[0].url).toBe("https://mybusiness.googleapis.com/v4/accounts/1/locations/7/localPosts");
    expect(sent()).toEqual({ topicType: "STANDARD", languageCode: "en", summary: "Open late" });
    await publish("Book", [], { button: "BOOK", buttonUrl: " https://cafe.example " });
    expect(sent().callToAction).toEqual({ actionType: "BOOK", url: "https://cafe.example" });
    await publish("Call", [], { button: "CALL", buttonUrl: "https://cafe.example" });
    expect(sent().callToAction).toEqual({ actionType: "CALL" });
  });

  it("reports a rejected post, and one Google is still checking", async () => {
    routes = [[/localPosts/, { name: "n", state: "REJECTED" }]];
    await expect(publish("bad")).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/content policy/) });
    routes = [[/localPosts/, { name: "n", state: "PROCESSING" }]];
    expect(await publish("ok")).toMatchObject({ url: "", note: expect.stringMatching(/still checking/) });
    routes = [[/localPosts/, {}, 500]];
    await expect(publish("maybe sent")).rejects.toMatchObject({ retryable: false });
  });
});

describe("photos", () => {
  const id = "0b6a3c1e-1111-4222-8333-944455556666";
  let photo: MediaItem;
  beforeAll(async () => {
    const file = path.join(dir, `${id}.jpg`);
    // Noise, so it doesn't compress well.
    const noise = { create: { width: 2600, height: 2600, channels: 3 as const, background: "red", noise: { type: "gaussian" as const, mean: 128, sigma: 90 } } };
    await sharp(noise).jpeg({ quality: 100 }).toFile(file);
    photo = { mediaId: id, kind: "image", mime: "image/jpeg", path: file, url: `https://media.example/media/${id}.jpg`, sizeBytes: (await stat(file)).size, width: 2600, height: 2600, durationSeconds: null, altText: "" };
  });

  it("shrinks a JPEG over the limit, and leaves one that fits alone", async () => {
    expect(photo.sizeBytes).toBeGreaterThan(5_000_000);
    expect(await asJpeg(photo)).toBe(photo);
    routes = [POST];
    await publish("", [photo]);
    expect(sent().media).toEqual([{ mediaFormat: "PHOTO", sourceUrl: `https://media.example/media/${id}.ig.jpg` }]);
    const made = path.join(dir, `${id}.ig.jpg`);
    expect((await stat(made)).size).toBeLessThanOrEqual(5_000_000);
    expect((await sharp(made).metadata()).format).toBe("jpeg");
  });

  it("makes a smaller copy when the cached one is too big", async () => {
    const png = { ...photo, mediaId: "0b6a3c1e-2222-4222-8333-944455556666", mime: "image/png" };
    const full = await asJpeg(png);
    const small = await asJpeg(png, 1_500_000);
    expect(full.sizeBytes).toBeGreaterThan(1_500_000);
    expect(small).toMatchObject({ path: full.path, mime: "image/jpeg" });
    expect(small.sizeBytes).toBeLessThanOrEqual(1_500_000);
  });
});

it("checks buttons and photos before a post is scheduled", () => {
  const check = (options: Record<string, string>, size = 800, mime = "image/webp") =>
    validatePart("googlebusiness", { text: "hi", media: [{ kind: "image", mime, width: size, height: 800 }] }, options);
  expect(check({ button: "none" })).toEqual([]);
  expect(check({ button: "SHOP", buttonUrl: "https://cafe.example" })).toEqual([]);
  expect(check({ button: "CALL" })).toEqual([]);
  expect(check({ button: "SHOP" })).toEqual([expect.stringMatching(/must be a web address/)]);
  expect(check({ button: "SHOP", buttonUrl: "javascript:alert(1)" })).toEqual([expect.stringMatching(/must be a web address/)]);
  expect(check({ buttonUrl: "https://cafe.example" })).toEqual([expect.stringMatching(/pick a Button/)]);
  expect(check({}, 200)).toEqual([expect.stringMatching(/250 pixels/)]);
  expect(check({}, 800, "image/gif")).toEqual([expect.stringMatching(/unsupported image/)]);
});
