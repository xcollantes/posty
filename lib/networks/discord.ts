/**
 * Discord channels, through a webhook the user makes in the channel's settings.
 * Docs: https://docs.discord.com/developers/resources/webhook
 */
import { openAsBlob } from "node:fs";
import { fitImage, type MediaItem } from "@/lib/media";
import { NETWORKS } from "./catalog";
import { type FetchOptions, fetchJson, NetworkError } from "./http";
import type { Network, Part, PublishResult } from "./types";

// Discord's limit for a whole message is 25 MiB, so images share this.
const MAX_IMAGES_BYTES = 24_000_000;
const MAX_ALT_TEXT = 1024;
const SUPPRESS_EMBEDS = 1 << 2;
const SUPPRESS_NOTIFICATIONS = 1 << 12;

type Webhook = { id: string; name: string | null; avatar: string | null; guild_id?: string };
type Message = { id: string; channel_id: string; reactions?: { count: number }[] };

/** The ID and token in a webhook's URL. Null for any other address. */
export function parseWebhook(raw: string): { id: string; token: string } | null {
  const m = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/(\d+)\/([\w-]+)\/?$/.exec(raw.trim());
  return m && { id: m[1], token: m[2] };
}

/** The token is in the URL, so never put this URL in an error or a log. */
async function call<T>(id: string, token: string, path = "", opts: FetchOptions = {}): Promise<T> {
  try {
    return await fetchJson<T>(`https://discord.com/api/v10/webhooks/${id}/${token}${path}`, opts);
  } catch (err) {
    if (!(err instanceof NetworkError)) throw err;
    // 10015: Unknown Webhook. Discord asks apps to stop using one that's gone.
    if (err.status === 401 || (err.status === 404 && err.message.includes("10015"))) {
      throw new NetworkError("This webhook no longer exists. Make a new one in Discord and connect it.", err.status, false, true);
    }
    if (err.status === 413 || err.message.includes("40005") || err.message.includes("50045")) {
      throw new NetworkError("The files are too big for this Discord server", err.status);
    }
    if (err.message.includes("220001")) throw new NetworkError("This is a forum channel, so the post needs a Forum post title", err.status);
    if (err.message.includes("220003")) throw new NetworkError("Only forum channels take a Forum post title. Leave it empty.", err.status);
    throw err;
  }
}

async function file(item: MediaItem, maxBytes: number): Promise<Blob> {
  // Reason: servers with boosts take bigger files, so Discord decides on these.
  if (item.kind === "video" || item.mime === "image/gif") return openAsBlob(item.path, { type: item.mime });
  const blob = await fitImage(item, maxBytes);
  if (!blob) throw new NetworkError("An image is too big for Discord");
  return blob;
}

async function publish(
  id: string,
  token: string,
  guildId: unknown,
  { text, media }: Part,
  options: Record<string, string>,
): Promise<PublishResult> {
  const on = (key: string) => options[key] === "true";
  const title = options.title?.trim();
  const body = {
    content: text,
    // Reason: without this, "@everyone" in a post pings the whole server.
    allowed_mentions: { parse: on("ping") ? ["everyone", "roles", "users"] : [] },
    flags: (on("noPreview") ? SUPPRESS_EMBEDS : 0) | (on("silent") ? SUPPRESS_NOTIFICATIONS : 0),
    ...(title ? { thread_name: title } : {}),
  };
  let payload: FetchOptions = { json: body };
  if (media.length) {
    const form = new FormData();
    const attachments = media.map((m, i) => ({ id: i, ...(m.altText ? { description: m.altText.slice(0, MAX_ALT_TEXT) } : {}) }));
    form.set("payload_json", JSON.stringify({ ...body, attachments }));
    for (const [i, item] of media.entries()) {
      form.set(`files[${i}]`, await file(item, MAX_IMAGES_BYTES / media.length), item.path.split("/").pop());
    }
    payload = { body: form, timeoutMs: 10 * 60_000 };
  }
  const message = await call<Message>(id, token, "?wait=true", { method: "POST", final: true, ...payload });
  return {
    // A forum post is its own thread, which metrics need to find the message.
    id: title ? `${message.channel_id}/${message.id}` : message.id,
    url: guildId ? `https://discord.com/channels/${guildId}/${message.channel_id}/${message.id}` : "",
  };
}

export const discord: Network = {
  id: "discord",
  info: NETWORKS.discord,
  connect: {
    kind: "form",
    fields: [
      {
        name: "url",
        label: "Webhook URL",
        type: "password",
        placeholder: "https://discord.com/api/webhooks/…",
        help: "In Discord: Edit Channel → Integrations → Webhooks → New Webhook → Copy Webhook URL.",
      },
    ],
    async verify(input) {
      const webhook = parseWebhook(input.url ?? "");
      if (!webhook) throw new NetworkError("That isn't a webhook URL. It looks like https://discord.com/api/webhooks/123/abc…");
      const { id, name, avatar, guild_id } = await call<Webhook>(webhook.id, webhook.token);
      return [
        {
          providerAccountId: id,
          name: name ?? "Discord",
          avatarUrl: avatar ? `https://cdn.discordapp.com/avatars/${id}/${avatar}.png` : null,
          accessToken: webhook.token,
          meta: { guildId: guild_id },
        },
      ];
    },
  },
  publish: (acct, part, ctx) => publish(acct.providerAccountId, acct.accessToken, acct.meta.guildId, part, ctx.options),
  async metrics(acct, providerPostId) {
    const [messageId, threadId] = providerPostId.split("/").reverse();
    const path = `/messages/${messageId}${threadId ? `?thread_id=${threadId}` : ""}`;
    const { reactions = [] } = await call<Message>(acct.providerAccountId, acct.accessToken, path);
    return { likes: reactions.reduce((sum, r) => sum + r.count, 0) };
  },
  /** Refresh also says whether the webhook still exists. */
  async refreshMeta(acct) {
    const { guild_id } = await call<Webhook>(acct.providerAccountId, acct.accessToken);
    return { guildId: guild_id };
  },
};
