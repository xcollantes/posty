// Client-safe description of every network: limits, counters and the
// per-post options the composer shows. Server code lives in ./<id>.ts.
import twitter from "twitter-text";
import { codePoints, countWithUrls, graphemes, threadsCount, utf8Bytes } from "@/lib/text";
import { listOf } from "./options";

export const NETWORK_IDS = [
  "facebook",
  "instagram",
  "threads",
  "x",
  "linkedin",
  "pinterest",
  "youtube",
  "tiktok",
  "deviantart",
  "fanvue",
  "bluesky",
  "mastodon",
  "xenforo",
] as const;
export type NetworkId = (typeof NETWORK_IDS)[number];

export type OptionField = {
  key: string;
  label: string;
  /** multi: comma-separated choices; datetime: ISO 8601 with an offset. */
  type: "select" | "multi" | "text" | "textarea" | "checkbox" | "datetime";
  choices?: { value: string; label: string }[];
  /** Load choices from the account's meta (e.g. Pinterest boards). */
  choicesFromMeta?: string;
  default?: string;
  required?: boolean;
  help?: string;
  /** Collapsible group in the composer. Absent = always shown. */
  section?: string;
};

export type NetworkInfo = {
  id: NetworkId;
  label: string;
  maxChars: number;
  /** Character count as the network sees it. `meta` is the account's meta. */
  count: (text: string, meta?: Record<string, unknown>) => number;
  maxImages: number;
  maxVideos: number;
  /** Images and a video in one post? */
  mixedMedia: boolean;
  requiresMedia: "none" | "any" | "image" | "video";
  imageMimes: string[];
  threads: boolean;
  firstComment: boolean;
  options: OptionField[];
  connectKind: "oauth" | "form";
  /** Shown in the composer and accounts page. */
  warning?: string;
};

const IMG = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const FIRST_COMMENT: OptionField = {
  key: "firstComment",
  label: "First comment",
  type: "textarea",
  help: "Posted as a reply/comment right after publishing.",
};

export const NETWORKS: Record<NetworkId, NetworkInfo> = {
  facebook: {
    id: "facebook",
    label: "Facebook Page",
    maxChars: 63206,
    count: codePoints,
    maxImages: 10,
    maxVideos: 1,
    mixedMedia: false,
    requiresMedia: "none",
    imageMimes: ["image/jpeg", "image/png", "image/gif"],
    threads: false,
    firstComment: true,
    connectKind: "oauth",
    options: [
      {
        key: "type",
        label: "Post type",
        type: "select",
        default: "post",
        choices: [
          { value: "post", label: "Feed post" },
          { value: "reel", label: "Reel (video)" },
          { value: "story", label: "Story" },
        ],
      },
      FIRST_COMMENT,
    ],
  },
  instagram: {
    id: "instagram",
    label: "Instagram",
    maxChars: 2200,
    count: codePoints,
    maxImages: 20,
    maxVideos: 20,
    mixedMedia: true,
    requiresMedia: "any",
    imageMimes: IMG,
    threads: false,
    firstComment: true,
    connectKind: "oauth",
    options: [
      {
        key: "type",
        label: "Post type",
        type: "select",
        default: "feed",
        choices: [
          { value: "feed", label: "Feed (image / carousel)" },
          { value: "reel", label: "Reel (video)" },
          { value: "story", label: "Story" },
        ],
      },
      FIRST_COMMENT,
    ],
    warning: "Images are converted to JPEG. Feed images must be between 4:5 and 1.91:1.",
  },
  threads: {
    id: "threads",
    label: "Threads",
    maxChars: 500,
    count: threadsCount,
    maxImages: 20,
    maxVideos: 20,
    mixedMedia: true,
    requiresMedia: "none",
    imageMimes: ["image/jpeg", "image/png"],
    threads: true,
    firstComment: true,
    connectKind: "oauth",
    options: [FIRST_COMMENT],
  },
  x: {
    id: "x",
    label: "X",
    maxChars: 280,
    count: (text, meta) => {
      const premium = meta?.subscriptionType && meta.subscriptionType !== "None";
      // Reason: twitter-text's weighting is what X enforces (URL = 23, emoji = 2).
      return premium ? codePoints(text) : twitter.parseTweet(text).weightedLength;
    },
    maxImages: 4,
    maxVideos: 1,
    mixedMedia: false,
    requiresMedia: "none",
    imageMimes: IMG,
    threads: true,
    firstComment: true,
    connectKind: "oauth",
    options: [FIRST_COMMENT],
    warning: "X API is pay-per-use: about $0.015 per post, $0.20 if the post contains a link.",
  },
  linkedin: {
    id: "linkedin",
    label: "LinkedIn",
    maxChars: 3000,
    count: codePoints,
    maxImages: 20,
    maxVideos: 1,
    mixedMedia: false,
    requiresMedia: "none",
    imageMimes: ["image/jpeg", "image/png", "image/gif"],
    threads: false,
    firstComment: true,
    connectKind: "oauth",
    options: [FIRST_COMMENT],
    warning: "LinkedIn tokens last 60 days and can't be refreshed: reconnect when prompted.",
  },
  pinterest: {
    id: "pinterest",
    label: "Pinterest",
    maxChars: 800,
    count: codePoints,
    maxImages: 5,
    maxVideos: 1,
    mixedMedia: false,
    requiresMedia: "any",
    imageMimes: ["image/jpeg", "image/png"],
    threads: false,
    firstComment: false,
    connectKind: "oauth",
    options: [
      { key: "boardId", label: "Board", type: "select", choicesFromMeta: "boards", required: true },
      { key: "title", label: "Title", type: "text", help: "Up to 100 characters." },
      { key: "link", label: "Destination link", type: "text" },
    ],
    warning: "Until your app has Standard access, pins are visible only to you.",
  },
  youtube: {
    id: "youtube",
    label: "YouTube",
    maxChars: 5000,
    count: utf8Bytes,
    maxImages: 0,
    maxVideos: 1,
    mixedMedia: false,
    requiresMedia: "video",
    imageMimes: [],
    threads: false,
    firstComment: false,
    connectKind: "oauth",
    options: [
      { key: "title", label: "Title", type: "text", required: true, help: "Up to 100 characters." },
      {
        key: "privacy",
        label: "Visibility",
        type: "select",
        default: "public",
        choices: [
          { value: "public", label: "Public" },
          { value: "unlisted", label: "Unlisted" },
          { value: "private", label: "Private" },
        ],
      },
    ],
  },
  tiktok: {
    id: "tiktok",
    label: "TikTok",
    maxChars: 2200,
    count: codePoints,
    maxImages: 0,
    maxVideos: 1,
    mixedMedia: false,
    requiresMedia: "video",
    imageMimes: [],
    threads: false,
    firstComment: false,
    connectKind: "oauth",
    options: [
      {
        key: "mode",
        label: "Mode",
        type: "select",
        default: "inbox",
        choices: [
          { value: "inbox", label: "Send to TikTok inbox (finish in app)" },
          { value: "direct", label: "Direct post" },
        ],
      },
      {
        key: "privacy",
        label: "Direct post visibility",
        type: "select",
        default: "SELF_ONLY",
        choices: [
          { value: "SELF_ONLY", label: "Only me" },
          { value: "MUTUAL_FOLLOW_FRIENDS", label: "Friends" },
          { value: "FOLLOWER_OF_CREATOR", label: "Followers" },
          { value: "PUBLIC_TO_EVERYONE", label: "Everyone" },
        ],
      },
    ],
    warning: "Unaudited TikTok apps can only direct-post privately (Only me). Inbox mode lets you publish publicly from the app.",
  },
  deviantart: {
    id: "deviantart",
    label: "DeviantArt",
    // ponytail: the docs give no description limit, so this is a cautious
    // guess. Raise it if DeviantArt turns out to allow more.
    maxChars: 5000,
    count: codePoints,
    maxImages: 1,
    maxVideos: 0,
    mixedMedia: false,
    requiresMedia: "image",
    imageMimes: ["image/jpeg", "image/png", "image/gif"],
    threads: false,
    firstComment: false,
    connectKind: "oauth",
    options: [
      { key: "title", label: "Title", type: "text", required: true, help: "Up to 50 characters." },
      {
        key: "tags",
        label: "Tags",
        type: "text",
        help: "Letters, numbers and underscores, separated by spaces or commas.",
      },
      {
        key: "mature",
        label: "Mature content",
        type: "select",
        default: "none",
        choices: [
          { value: "none", label: "None" },
          { value: "moderate", label: "Moderate" },
          { value: "strict", label: "Strict" },
        ],
      },
      {
        key: "aiGenerated",
        label: "AI-generated",
        type: "checkbox",
        // Reason: optionErrors checks these, so an MCP client sending "yes"
        // gets an error instead of silently losing the label.
        choices: [
          { value: "true", label: "Yes" },
          { value: "false", label: "No" },
        ],
      },
    ],
  },
  fanvue: {
    id: "fanvue",
    label: "Fanvue",
    maxChars: 5000,
    count: codePoints,
    // ponytail: Fanvue documents no media count or image type list, so these
    // are guesses. Tighten them if it refuses a post.
    maxImages: 20,
    maxVideos: 20,
    mixedMedia: true,
    requiresMedia: "none",
    imageMimes: IMG,
    threads: false,
    firstComment: true,
    connectKind: "oauth",
    options: [
      {
        key: "audience",
        label: "Audience",
        type: "select",
        default: "subscribers",
        choices: [
          { value: "subscribers", label: "Subscribers only" },
          { value: "followers-and-subscribers", label: "Followers and subscribers" },
        ],
      },
      {
        key: "price",
        label: "Price (USD)",
        type: "text",
        help: "Locks the files until a fan pays, e.g. 9.99. At least 3.00. Leave empty for no extra charge.",
      },
      {
        key: "teaser",
        label: "First file is the free teaser",
        type: "checkbox",
        help: "Shown before a fan pays. Needs a price and at least one more file.",
        choices: [
          { value: "true", label: "Yes" },
          { value: "false", label: "No" },
        ],
      },
      { ...FIRST_COMMENT, help: "Posted as a comment right after publishing. Up to 600 characters." },
    ],
  },
  bluesky: {
    id: "bluesky",
    label: "Bluesky",
    maxChars: 300,
    count: graphemes,
    maxImages: 4,
    maxVideos: 1,
    mixedMedia: false,
    requiresMedia: "none",
    imageMimes: ["image/jpeg", "image/png", "image/webp", "image/gif"],
    threads: true,
    firstComment: true,
    connectKind: "form",
    options: [FIRST_COMMENT],
  },
  mastodon: {
    id: "mastodon",
    label: "Mastodon",
    maxChars: 500,
    count: (text) => countWithUrls(text, 23),
    maxImages: 4,
    maxVideos: 1,
    mixedMedia: false,
    requiresMedia: "none",
    imageMimes: IMG,
    threads: true,
    firstComment: true,
    connectKind: "oauth",
    options: [
      {
        key: "visibility",
        label: "Visibility",
        type: "select",
        default: "public",
        choices: [
          { value: "public", label: "Public" },
          { value: "unlisted", label: "Unlisted" },
          { value: "private", label: "Followers only" },
        ],
      },
      { key: "spoiler", label: "Content warning", type: "text" },
      FIRST_COMMENT,
    ],
  },
  xenforo: {
    id: "xenforo",
    label: "XenForo forum",
    // ponytail: a cautious guess at XenForo's default message limit. Raise
    // it if forums turn out to allow more.
    maxChars: 10000,
    count: codePoints,
    maxImages: 10,
    maxVideos: 0,
    mixedMedia: false,
    requiresMedia: "none",
    // Reason: older XenForo versions refuse webp attachments by default.
    imageMimes: ["image/jpeg", "image/png", "image/gif"],
    threads: false,
    firstComment: false,
    connectKind: "form",
    options: [
      {
        key: "target",
        label: "Post to",
        type: "text",
        required: true,
        help: "A thread URL to reply to it, or a forum URL to start a new thread there.",
      },
      { key: "title", label: "Thread title", type: "text", help: "Only for a new thread. Up to 150 characters." },
    ],
    warning: "Posts as you, logged in with your forum password. Check each forum's rules on automated posting.",
  },
};

export type CredentialField = {
  name: string;
  label: string;
  /** password: never echoed back; boolean: a [false, true] choice of `choices`. */
  type: "text" | "password" | "textarea" | "boolean";
  choices?: [string, string];
  help?: string;
};

const appKeys = (id = "Client ID", secret = "Client secret"): CredentialField[] => [
  { name: "clientId", label: id, type: "text" },
  { name: "clientSecret", label: secret, type: "password" },
];

/**
 * The app credentials each workspace stores (lib/vault.ts). Write-only: the
 * browser only ever learns whether they're set.
 */
export const CREDENTIALS = {
  facebook: appKeys("App ID", "App secret"),
  instagram: [
    ...appKeys("App ID", "App secret"),
    { name: "configId", label: "Configuration ID", type: "text", help: "From Facebook Login for Business → Configurations." },
  ],
  threads: appKeys("Threads app ID", "Threads app secret"),
  x: appKeys("OAuth 2.0 Client ID", "OAuth 2.0 Client Secret"),
  linkedin: appKeys(),
  pinterest: [
    ...appKeys("App ID", "App secret key"),
    {
      name: "sandbox",
      label: "API",
      type: "boolean",
      choices: ["Production", "Sandbox (Trial access apps)"],
    },
  ],
  youtube: appKeys(),
  tiktok: appKeys("Client key"),
  deviantart: appKeys("client_id", "client_secret"),
  fanvue: appKeys(),
  gcs: [
    { name: "bucket", label: "Bucket", type: "text" },
    {
      name: "serviceAccountKey",
      label: "Service account key (JSON)",
      type: "textarea",
      help: "Paste the whole key file. Only its email and private key are kept.",
    },
  ],
} satisfies Record<string, CredentialField[]>;
export type CredentialProvider = keyof typeof CREDENTIALS;
/** Networks whose connect needs a developer app. */
export type AppNetwork = Exclude<CredentialProvider, "gcs">;

export const isCredentialProvider = (p: string): p is CredentialProvider => Object.hasOwn(CREDENTIALS, p);

/** Character limit for an account (Mastodon instances and X Premium differ). */
export function maxCharsFor(id: NetworkId, meta?: Record<string, unknown>): number {
  if (id === "mastodon" && typeof meta?.maxChars === "number") return meta.maxChars;
  if (id === "x" && meta?.subscriptionType && meta.subscriptionType !== "None") return 25000;
  return NETWORKS[id].maxChars;
}

/** Tags from the composer's free-text field, without any leading "#". */
export function deviantArtTags(raw = ""): string[] {
  return raw
    .split(/[\s,]+/)
    .map((tag) => tag.replace(/^#/, ""))
    .filter(Boolean);
}

/** A Fanvue price in cents, from dollars like "9.99" or "$9". Null if it isn't one. */
export function fanvueCents(raw = ""): number | null {
  const m = raw.trim().match(/^\$?(\d+(?:\.\d{1,2})?)$/);
  return m ? Math.round(Number(m[1]) * 100) : null;
}

/** Problems with a Fanvue post's options. The publisher checks these too. */
export function fanvueErrors(options: Record<string, string>, mediaCount: number): string[] {
  const errors: string[] = [];
  const priced = Boolean(options.price?.trim());
  const cents = fanvueCents(options.price);
  if (priced && cents === null) errors.push("Fanvue: price must be in dollars, like 9.99");
  if (cents !== null && cents < 300) errors.push("Fanvue: price must be at least $3.00");
  if (priced && !mediaCount) errors.push("Fanvue: a price needs an image or video");
  if (options.teaser === "true") {
    if (!priced) errors.push("Fanvue: a teaser needs a price");
    if (mediaCount < 2) errors.push("Fanvue: a teaser needs at least one more file");
  }
  if (codePoints(options.firstComment?.trim() ?? "") > 600) {
    errors.push("Fanvue: first comment is over 600 characters");
  }
  return errors;
}

/**
 * The thread or forum a XenForo URL points at, with friendly URLs
 * (/threads/title.123/) or without (index.php?threads/title.123/). A post
 * URL (/threads/title.123/post-456) gives its thread.
 */
export function xenforoTarget(raw: string): { kind: "thread" | "forum"; id: string; host: string } | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  const m = (u.pathname + u.search).match(/[?/](threads|forums)\/(?:[^/?#&]*\.)?(\d+)(?:[/&#]|$)/);
  if (!m) return null;
  return { kind: m[1] === "threads" ? "thread" : "forum", id: m[2], host: bareHost(u.host) };
}

export const bareHost = (host: string) => host.replace(/^www\./, "");

/** The parts of an account's meta safe to show. The rest can hold secrets. */
export function safeMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const safe = ["boards", "maxChars", "maxMedia", "subscriptionType", "handle", "forumUrl"];
  return Object.fromEntries(Object.entries(meta).filter(([k]) => safe.includes(k)));
}

/**
 * Options a network wouldn't understand. Publishers read only the keys they
 * know, so a typo like `privacy` on Mastodon would silently post publicly.
 */
export function optionErrors(id: NetworkId, options: Record<string, string>): string[] {
  const { label, options: fields } = NETWORKS[id];
  return Object.entries(options).flatMap(([key, value]) => {
    const field = fields.find((f) => f.key === key);
    if (!field) {
      const valid = fields.map((f) => f.key).join(", ") || "none";
      return [`${label}: unknown option "${key}" (valid: ${valid})`];
    }
    const multi = field.type === "multi";
    const values = multi ? listOf(value) : [value];
    if (field.choices && !values.every((v) => field.choices!.some((c) => c.value === v))) {
      const valid = field.choices.map((c) => c.value).join(", ");
      return [`${label}: ${key} must be one ${multi ? "or more " : ""}of ${valid}`];
    }
    return [];
  });
}

export type MediaLike = { kind: "image" | "video"; mime: string; width: number | null; height: number | null };

/** Problems with a post part for a network, as human-readable strings. */
export function validatePart(
  id: NetworkId,
  part: { text: string; media: MediaLike[] },
  options: Record<string, string>,
  meta?: Record<string, unknown>,
): string[] {
  const n = NETWORKS[id];
  const errors: string[] = [];
  const images = part.media.filter((m) => m.kind === "image");
  const videos = part.media.filter((m) => m.kind === "video");
  const count = n.count(part.text, meta);
  const max = maxCharsFor(id, meta);
  if (count > max) errors.push(`${n.label}: ${count}/${max} characters`);
  if (images.length > n.maxImages) errors.push(`${n.label}: at most ${n.maxImages} images`);
  if (videos.length > n.maxVideos) errors.push(`${n.label}: at most ${n.maxVideos} video`);
  if (!n.mixedMedia && images.length && videos.length) errors.push(`${n.label}: can't mix images and video`);
  if (n.requiresMedia === "any" && !part.media.length) errors.push(`${n.label}: needs an image or video`);
  if (n.requiresMedia === "image" && !images.length) errors.push(`${n.label}: needs an image`);
  if (n.requiresMedia === "video" && !videos.length) errors.push(`${n.label}: needs a video`);
  if (n.imageMimes.length && images.some((m) => !n.imageMimes.includes(m.mime) && id !== "instagram")) {
    errors.push(`${n.label}: unsupported image type`);
  }
  if (!part.text.trim() && !part.media.length) errors.push(`${n.label}: post is empty`);
  if (id === "instagram") {
    const type = options.type ?? "feed";
    if (type === "reel" && (videos.length !== 1 || images.length)) errors.push("Instagram: a reel needs exactly one video");
    if (type === "story" && part.media.length !== 1) errors.push("Instagram: a story needs exactly one image or video");
    if (type === "feed") {
      for (const m of images) {
        if (m.width && m.height) {
          const r = m.width / m.height;
          if (r < 0.8 - 0.01 || r > 1.91 + 0.01) errors.push("Instagram: feed images must be between 4:5 and 1.91:1");
        }
      }
    }
  }
  if (id === "facebook") {
    const type = options.type ?? "post";
    if (type === "reel" && videos.length !== 1) errors.push("Facebook: a reel needs exactly one video");
    if (type === "story" && part.media.length !== 1) errors.push("Facebook: a story needs exactly one image or video");
  }
  for (const f of n.options) {
    if (f.required && !options[f.key]?.trim()) errors.push(`${n.label}: ${f.label} is required`);
  }
  if (id === "youtube" && (options.title ?? "").length > 100) errors.push("YouTube: title is over 100 characters");
  if (id === "pinterest" && (options.title ?? "").length > 100) errors.push("Pinterest: title is over 100 characters");
  if (id === "xenforo" && options.target?.trim()) {
    const target = xenforoTarget(options.target);
    const forum = typeof meta?.forumUrl === "string" ? bareHost(new URL(meta.forumUrl).host) : null;
    // Reason: a thread id from another forum would post into an unrelated thread here.
    if (!target) errors.push("XenForo forum: Post to must be a thread or forum URL");
    else if (forum && target.host !== forum) errors.push(`XenForo forum: Post to must be a URL on ${forum}`);
    else if (target.kind === "forum" && !options.title?.trim()) errors.push("XenForo forum: a new thread needs a title");
  }
  if (id === "xenforo" && (options.title ?? "").length > 150) errors.push("XenForo forum: title is over 150 characters");
  if (id === "deviantart") {
    if ((options.title ?? "").length > 50) errors.push("DeviantArt: title is over 50 characters");
    if (deviantArtTags(options.tags).some((tag) => !/^\w+$/.test(tag))) {
      errors.push("DeviantArt: tags can use only letters, numbers and underscores");
    }
  }
  if (id === "fanvue") errors.push(...fanvueErrors(options, part.media.length));
  return [...new Set(errors)];
}
