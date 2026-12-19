/**
 * Telegram channels and groups, through a bot the user makes with @BotFather.
 * Docs: https://core.telegram.org/bots/api
 */
import { openAsBlob } from "node:fs";
import { fitImage, type MediaItem } from "@/lib/media";
import { NETWORKS } from "./catalog";
import { fetchJson, NetworkError } from "./http";
import type { Network, Part, PublishResult } from "./types";

const MAX_PHOTO_BYTES = 10_000_000;
const MAX_VIDEO_BYTES = 50_000_000;
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

type Chat = { id: number; type: string; title?: string; username?: string };
type Message = { message_id: number; chat: Chat };
type Member = { status: string; can_post_messages?: boolean; can_send_messages?: boolean };

/** The bot token is in the URL, so never put this URL in an error or a log. */
async function call<T>(token: string, method: string, body: Record<string, unknown> | FormData, final = false): Promise<T> {
  const { result } = await fetchJson<{ result: T }>(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    final,
    ...(body instanceof FormData ? { body, timeoutMs: UPLOAD_TIMEOUT_MS } : { json: body }),
  });
  return result;
}

/**
 * The chat_id for what people paste: @name, t.me/name, a numeric ID, or a link
 * to a message in a private channel (t.me/c/123/45). Null for an invite link,
 * which bots can't use.
 */
export function chatIdOf(raw: string): string | null {
  const value = raw.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (/^-?\d+$/.test(value)) return value;
  // Private chats' link IDs are their chat IDs without the -100 in front.
  const inside = /^(?:t|telegram)\.me\/c\/(\d+)(?:\/\d+)*$/.exec(value);
  if (inside) return `-100${inside[1]}`;
  const name = /^(?:(?:t|telegram)\.me\/|@)?([a-z]\w{3,31})(?:\/\d+)?$/i.exec(value);
  return name ? `@${name[1]}` : null;
}

/** The chat, once it's sure the bot can post there. */
async function checkChat(token: string, chatId: string): Promise<Chat> {
  let chat: Chat;
  let member: Member;
  try {
    const bot = await call<{ id: number }>(token, "getMe", {});
    chat = await call<Chat>(token, "getChat", { chat_id: chatId });
    member = await call<Member>(token, "getChatMember", { chat_id: chat.id, user_id: bot.id });
  } catch (err) {
    const status = err instanceof NetworkError ? err.status : null;
    if (status === 401 || status === 404) throw new NetworkError("Telegram doesn't know this bot token. Copy it again from @BotFather.", status, false, true);
    if (status === 400 || status === 403) throw new NetworkError("The bot can't see that chat. Add the bot to it first, then try again.", status);
    throw err;
  }
  if (chat.type === "private") throw new NetworkError("That's a person, not a channel or group");
  const canPost =
    member.status === "creator" ||
    (chat.type === "channel"
      ? member.status === "administrator" && member.can_post_messages === true
      : member.status === "administrator" || member.status === "member" || (member.status === "restricted" && member.can_send_messages === true));
  if (!canPost) {
    throw new NetworkError(
      chat.type === "channel" ? "Make the bot an admin of the channel, allowed to post messages" : "The bot isn't allowed to send messages in that group",
    );
  }
  return chat;
}

function toResult({ message_id, chat }: Message): PublishResult {
  // Basic groups have no links to messages, only supergroups and channels do.
  const inside = /^-100(\d+)$/.exec(String(chat.id));
  const url = chat.username ? `https://t.me/${chat.username}/${message_id}` : inside ? `https://t.me/c/${inside[1]}/${message_id}` : "";
  return { id: String(message_id), url };
}

async function file(item: MediaItem): Promise<Blob> {
  if (item.kind === "video" || item.mime === "image/gif") {
    if (item.sizeBytes > MAX_VIDEO_BYTES) throw new NetworkError("Telegram takes videos and GIFs up to 50 MB");
    return openAsBlob(item.path, { type: item.mime });
  }
  // Reason: Telegram also refuses photos over 10,000 pixels in width plus
  // height. An endless size makes fitImage scale those down too.
  const tooWide = (item.width ?? 0) + (item.height ?? 0) > 10_000;
  const blob = await fitImage(tooWide ? { ...item, sizeBytes: Infinity } : item, MAX_PHOTO_BYTES);
  if (!blob) throw new NetworkError("A photo is too big for Telegram (10 MB)");
  return blob;
}

const details = (item: MediaItem) =>
  item.kind === "video"
    ? {
        supports_streaming: true,
        ...(item.width && item.height ? { width: item.width, height: item.height } : {}),
        ...(item.durationSeconds ? { duration: Math.round(item.durationSeconds) } : {}),
      }
    : {};

async function publish(token: string, chatId: string, { text, media }: Part, options: Record<string, string>): Promise<PublishResult> {
  const on = (key: string) => options[key] === "true";
  const common = { chat_id: chatId, disable_notification: on("silent"), protect_content: on("protect") };
  if (!media.length) {
    return toResult(
      await call<Message>(token, "sendMessage", { ...common, text, link_preview_options: { is_disabled: on("noPreview") } }, true),
    );
  }

  const form = new FormData();
  const set = (fields: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(fields)) form.set(key, typeof value === "string" ? value : JSON.stringify(value));
  };
  set(common);
  if (media.length === 1) {
    const [item] = media;
    const kind = item.kind === "video" ? "video" : item.mime === "image/gif" ? "animation" : "photo";
    set({ caption: text, has_spoiler: on("spoiler"), ...details(item) });
    form.set(kind, await file(item), item.path.split("/").pop());
    return toResult(await call<Message>(token, { video: "sendVideo", animation: "sendAnimation", photo: "sendPhoto" }[kind], form, true));
  }
  for (const [i, item] of media.entries()) form.set(`file${i}`, await file(item), item.path.split("/").pop());
  set({
    media: media.map((item, i) => ({
      type: item.kind === "video" ? "video" : "photo",
      media: `attach://file${i}`,
      has_spoiler: on("spoiler"),
      ...details(item),
      // An album shows the caption of its first item.
      ...(i === 0 ? { caption: text } : {}),
    })),
  });
  const [first] = await call<Message[]>(token, "sendMediaGroup", form, true);
  return toResult(first);
}

export const telegram: Network = {
  id: "telegram",
  info: NETWORKS.telegram,
  connect: {
    kind: "form",
    fields: [
      { name: "token", label: "Bot token", type: "password", help: "Get the token from @BotFather, then add the bot to your channel as an admin who can post." },
      {
        name: "chat",
        label: "Channel or group",
        type: "text",
        placeholder: "@mychannel",
        help: "For a private channel, paste the link to any message in it.",
      },
    ],
    async verify(input) {
      const token = input.token?.trim() ?? "";
      if (!/^\d+:[\w-]+$/.test(token)) throw new NetworkError("That isn't a bot token. It looks like 123456:ABC-DEF…");
      const chatId = chatIdOf(input.chat ?? "");
      if (!chatId) throw new NetworkError("Enter @name, or the link to a message in a private channel. Invite links don't work.");
      const chat = await checkChat(token, chatId);
      return [
        { providerAccountId: String(chat.id), name: chat.title ?? chat.username ?? "Telegram", username: chat.username ?? null, accessToken: token },
      ];
    },
  },
  publish: (acct, part, ctx) => publish(acct.accessToken, acct.providerAccountId, part, ctx.options),
  /** Nothing to reload: this makes Refresh say whether the bot can still post. */
  async refreshMeta(acct) {
    await checkChat(acct.accessToken, acct.providerAccountId);
    return {};
  },
  // No metrics: bots can't read a post's views, and only hear of reactions as they happen.
};
