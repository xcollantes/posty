import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MediaItem } from "@/lib/media";
import { validatePart } from "@/lib/networks/catalog";
import { NetworkError } from "@/lib/networks/http";
import { chatIdOf, telegram } from "@/lib/networks/telegram";
import type { Account, FormConnect } from "@/lib/networks/types";

const TOKEN = "123456:ABC-DEF";
const CHANNEL = { id: -1001234567890, type: "channel", title: "News", username: "news" };

type Call = { method: string; body: Record<string, unknown> | FormData };

/** Stub the Bot API: one answer per method, as its result or [status, description]. */
function stub(answers: Record<string, unknown>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const [, token, method] = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(url)!;
    expect(token).toBe(TOKEN);
    calls.push({ method, body: init.body instanceof FormData ? init.body : JSON.parse(init.body as string) });
    const answer = answers[method];
    if (answer === undefined) throw new Error(`Unexpected call to ${method}`);
    const [status, description] = Array.isArray(answer) && typeof answer[0] === "number" ? (answer as [number, string]) : [200, ""];
    return Response.json(status === 200 ? { ok: true, result: answer } : { ok: false, error_code: status, description }, { status });
  });
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

const dir = mkdtempSync(path.join(tmpdir(), "posty-telegram-"));
const media = (name: string, mime: string, extra: Partial<MediaItem> = {}): MediaItem => {
  writeFileSync(path.join(dir, name), "bytes");
  return {
    mediaId: name,
    kind: mime.startsWith("video") ? "video" : "image",
    mime,
    path: path.join(dir, name),
    url: "",
    sizeBytes: 5,
    width: 100,
    height: 50,
    durationSeconds: null,
    altText: "",
    ...extra,
  };
};
const acct = { accessToken: TOKEN, providerAccountId: String(CHANNEL.id) } as Account;
const publish = (text: string, files: MediaItem[] = [], options: Record<string, string> = {}) =>
  telegram.publish(acct, { text, media: files }, { idempotencyKey: "k", options, log: () => {} });
const sent = (chat: object = CHANNEL) => ({ message_id: 7, chat });

describe("chatIdOf", () => {
  it.each([
    ["@news", "@news"],
    ["news", "@news"],
    ["https://t.me/news/12", "@news"],
    ["-1001234567890", "-1001234567890"],
    ["https://t.me/c/1234567890/45", "-1001234567890"],
    ["https://t.me/c/1234567890/3/45", "-1001234567890"],
    ["https://t.me/+AbCdEf", null],
    ["https://t.me/joinchat/AbCdEf", null],
    ["https://evil.example/news", null],
    ["", null],
  ])("reads %s", (raw, id) => expect(chatIdOf(raw)).toBe(id));
});

describe("connecting", () => {
  const verify = (input = { token: ` ${TOKEN} `, chat: "@news" }) => (telegram.connect as FormConnect).verify(input, "ws");
  const me = { id: 123456 };

  it("saves a channel the bot may post in", async () => {
    const calls = stub({ getMe: me, getChat: CHANNEL, getChatMember: { status: "administrator", can_post_messages: true } });
    expect(await verify()).toEqual([{ providerAccountId: "-1001234567890", name: "News", username: "news", accessToken: TOKEN }]);
    expect(calls.map((c) => [c.method, c.body])).toEqual([
      ["getMe", {}],
      ["getChat", { chat_id: "@news" }],
      ["getChatMember", { chat_id: CHANNEL.id, user_id: 123456 }],
    ]);
  });

  it("refuses a chat the bot can't post in, and says what to do", async () => {
    stub({ getMe: me, getChat: CHANNEL, getChatMember: { status: "administrator", can_post_messages: false } });
    await expect(verify()).rejects.toThrow(/admin of the channel/);
    stub({ getMe: me, getChat: { ...CHANNEL, type: "supergroup" }, getChatMember: { status: "left" } });
    await expect(verify()).rejects.toThrow(/isn't allowed/);
    stub({ getMe: me, getChat: [400, "Bad Request: chat not found"] });
    await expect(verify()).rejects.toThrow(/Add the bot/);
    stub({ getMe: [401, "Unauthorized"] });
    await expect(verify()).rejects.toThrow(/doesn't know this bot token/);
    stub({});
    await expect(verify({ token: "nope/../x", chat: "@news" })).rejects.toThrow(/isn't a bot token/);
  });
});

describe("publishing", () => {
  it("sends text with its options, and links to the post", async () => {
    const calls = stub({ sendMessage: sent() });
    expect(await publish("hi", [], { silent: "true", noPreview: "true" })).toEqual({ id: "7", url: "https://t.me/news/7" });
    expect(calls).toEqual([
      {
        method: "sendMessage",
        body: {
          chat_id: "-1001234567890",
          text: "hi",
          disable_notification: true,
          protect_content: false,
          link_preview_options: { is_disabled: true },
        },
      },
    ]);
  });

  it("links to private channels, and to nothing in a basic group", async () => {
    stub({ sendMessage: sent({ ...CHANNEL, username: undefined }) });
    expect((await publish("hi")).url).toBe("https://t.me/c/1234567890/7");
    stub({ sendMessage: sent({ id: -42, type: "group" }) });
    expect((await publish("hi")).url).toBe("");
  });

  it("picks the method for one file", async () => {
    for (const [name, mime, method, field] of [
      ["a.png", "image/png", "sendPhoto", "photo"],
      ["a.gif", "image/gif", "sendAnimation", "animation"],
      ["a.mp4", "video/mp4", "sendVideo", "video"],
    ]) {
      const calls = stub({ [method]: sent() });
      await publish("caption", [media(name, mime, { durationSeconds: 3.4 })], { spoiler: "true" });
      const body = calls[0].body as FormData;
      expect((body.get(field) as File).name).toBe(name);
      expect([body.get("caption"), body.get("has_spoiler"), body.get("duration")]).toEqual(["caption", "true", mime === "video/mp4" ? "3" : null]);
    }
  });

  it("sends several as an album with one caption", async () => {
    const calls = stub({ sendMediaGroup: [sent(), { ...sent(), message_id: 8 }] });
    expect((await publish("album", [media("a.png", "image/png"), media("b.mp4", "video/mp4")])).id).toBe("7");
    const body = calls[0].body as FormData;
    expect(JSON.parse(body.get("media") as string)).toEqual([
      { type: "photo", media: "attach://file0", has_spoiler: false, caption: "album" },
      { type: "video", media: "attach://file1", has_spoiler: false, supports_streaming: true, width: 100, height: 50 },
    ]);
    expect((body.get("file1") as File).name).toBe("b.mp4");
  });

  it("scales down a photo with too many pixels", async () => {
    const wide = media("wide.png", "image/png", { width: 9000, height: 1500 });
    await sharp({ create: { width: 9000, height: 1500, channels: 3, background: "red" } }).png().toFile(wide.path);
    const calls = stub({ sendPhoto: sent() });
    await publish("", [wide]);
    const photo = (calls[0].body as FormData).get("photo") as File;
    expect((await sharp(Buffer.from(await photo.arrayBuffer())).metadata()).width).toBe(2000);
  });

  it("retries only what can't have posted, and never shows the token", async () => {
    for (const [status, retryable, reconnect] of [
      [429, true, false],
      [500, false, false],
      [401, false, true],
      [403, false, false],
    ] as const) {
      stub({ sendMessage: [status, "Some description"] });
      const err = await publish("hi").catch((e) => e);
      expect(err).toBeInstanceOf(NetworkError);
      expect(err).toMatchObject({ retryable, reconnect, message: expect.stringContaining("Some description") });
      expect(err.message).not.toContain(TOKEN);
    }
    stub({});
    await expect(publish("", [media("big.mp4", "video/mp4", { sizeBytes: 60_000_000 })])).rejects.toThrow(/50 MB/);
  });
});

it("checks Telegram's own limits before a post is scheduled", () => {
  const check = (text: string, mimes: string[]) =>
    validatePart("telegram", { text, media: mimes.map((mime) => ({ kind: mime.startsWith("video") ? "video" : "image", mime, width: 1, height: 1 })) }, {});
  expect(check("x".repeat(4096), [])).toEqual([]);
  expect(check("x".repeat(4097), [])).toHaveLength(1);
  expect(check("x".repeat(1025), ["image/png"])).toEqual([expect.stringMatching(/1025\/1024/)]);
  expect(check("hi", ["image/gif"])).toEqual([]);
  expect(check("hi", ["image/gif", "image/png"])).toEqual([expect.stringMatching(/on its own/)]);
  expect(check("hi", [...Array(6).fill("image/png"), ...Array(5).fill("video/mp4")])).toEqual([expect.stringMatching(/at most 10/)]);
});
