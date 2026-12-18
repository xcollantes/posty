import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MediaItem } from "@/lib/media";
import { validatePart } from "@/lib/networks/catalog";
import { discord, parseWebhook } from "@/lib/networks/discord";
import type { Account, FormConnect } from "@/lib/networks/types";

const TOKEN = "abc_DEF-123";
const BASE = `https://discord.com/api/v10/webhooks/11/${TOKEN}`;

type Call = { url: string; init: RequestInit };
function stub(body: unknown, status = 200): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return Response.json(body, { status });
  });
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

const acct = { providerAccountId: "11", accessToken: TOKEN, meta: { guildId: "22" } } as unknown as Account;
const publish = (text: string, media: MediaItem[] = [], options: Record<string, string> = {}) =>
  discord.publish(acct, { text, media }, { idempotencyKey: "k", options, log: () => {} });
const message = { id: "44", channel_id: "33" };

it("reads only Discord's own webhook URLs", () => {
  const webhook = { id: "11", token: TOKEN };
  expect(parseWebhook(` https://discord.com/api/webhooks/11/${TOKEN} `)).toEqual(webhook);
  expect(parseWebhook(`https://discordapp.com/api/v10/webhooks/11/${TOKEN}/`)).toEqual(webhook);
  expect(parseWebhook(`https://canary.discord.com/api/webhooks/11/${TOKEN}`)).toEqual(webhook);
  expect(parseWebhook(`https://evil.example/api/webhooks/11/${TOKEN}`)).toBeNull();
  expect(parseWebhook(`https://discord.com.evil.example/api/webhooks/11/${TOKEN}`)).toBeNull();
  expect(parseWebhook(`https://discord.com/api/webhooks/11/../../users`)).toBeNull();
});

it("connects a webhook, and says when it's gone", async () => {
  const verify = () => (discord.connect as FormConnect).verify({ url: `https://discord.com/api/webhooks/11/${TOKEN}` }, "ws");
  const calls = stub({ id: "11", name: "News", avatar: "pic", guild_id: "22", channel_id: "33" });
  expect(await verify()).toEqual([
    {
      providerAccountId: "11",
      name: "News",
      avatarUrl: "https://cdn.discordapp.com/avatars/11/pic.png",
      accessToken: TOKEN,
      meta: { guildId: "22" },
    },
  ]);
  expect(calls[0].url).toBe(BASE);
  stub({ code: 10015, message: "Unknown Webhook" }, 404);
  await expect(verify()).rejects.toMatchObject({ reconnect: true, message: expect.stringMatching(/no longer exists/) });
});

describe("publishing", () => {
  it("pings nobody unless the post says so", async () => {
    let calls = stub(message);
    expect(await publish("hi @everyone")).toEqual({ id: "44", url: "https://discord.com/channels/22/33/44" });
    expect(calls[0].url).toBe(`${BASE}?wait=true`);
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ content: "hi @everyone", allowed_mentions: { parse: [] }, flags: 0 });
    calls = stub(message);
    await publish("hi", [], { ping: "true", silent: "true", noPreview: "true" });
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({
      allowed_mentions: { parse: ["everyone", "roles", "users"] },
      flags: 4096 + 4,
    });
  });

  it("uploads files with their alt text", async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "posty-discord-")), "a.png");
    writeFileSync(file, "bytes");
    const item = { kind: "image", mime: "image/png", path: file, sizeBytes: 5, altText: "A cat" } as MediaItem;
    const calls = stub(message);
    await publish("look", [item, { ...item, altText: "" }]);
    const form = calls[0].init.body as FormData;
    expect(JSON.parse(form.get("payload_json") as string)).toMatchObject({
      content: "look",
      attachments: [{ id: 0, description: "A cat" }, { id: 1 }],
    });
    expect((form.get("files[0]") as File).name).toBe("a.png");
    expect((form.get("files[1]") as File).size).toBe(5);
  });

  it("starts a forum post, and finds it again for its reactions", async () => {
    let calls = stub(message);
    const { id } = await publish("body", [], { title: " Release " });
    expect(JSON.parse(calls[0].init.body as string).thread_name).toBe("Release");
    calls = stub({ ...message, reactions: [{ count: 3 }, { count: 2 }] });
    expect(await discord.metrics!(acct, id)).toEqual({ likes: 5 });
    expect(calls[0].url).toBe(`${BASE}/messages/44?thread_id=33`);
    calls = stub(message);
    expect(await discord.metrics!(acct, "44")).toEqual({ likes: 0 });
    expect(calls[0].url).toBe(`${BASE}/messages/44`);
  });

  it("explains errors, and retries only what can't have posted", async () => {
    for (const [status, code, expected] of [
      [429, 0, { retryable: true }],
      [500, 0, { retryable: false, reconnect: false }],
      [404, 10015, { reconnect: true }],
      [400, 220001, { message: expect.stringMatching(/needs a Forum post title/), reconnect: false }],
      [413, 40005, { message: expect.stringMatching(/too big/) }],
    ] as const) {
      stub({ code, message: "x" }, status);
      const err = await publish("hi").catch((e) => e);
      expect(err).toMatchObject(expected);
      expect(err.message).not.toContain(TOKEN);
    }
  });
});

it("checks Discord's own limits before a post is scheduled", () => {
  const check = (n: number, title = "") =>
    validatePart("discord", { text: "hi", media: Array.from({ length: n }, (_, i) => ({ kind: i % 2 ? "video" : "image", mime: "image/png", width: 1, height: 1 })) }, { title });
  expect(check(10)).toEqual([]);
  expect(check(11)).toEqual([expect.stringMatching(/at most 10/)]);
  expect(check(0, "x".repeat(101))).toEqual([expect.stringMatching(/over 100/)]);
});
