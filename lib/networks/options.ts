// Client-safe composer options for DeviantArt, Fanvue and X, with the rules
// between them. The publishers run the same rules again before posting.
import { codePoints, splitGrapheme } from "@/lib/text";
import type { OptionField } from "./catalog";

type Options = Record<string, string>;
type Kinds = { kind: "image" | "video" }[];
type Meta = Record<string, unknown>;

/** Values of a `multi` option, which is stored comma-separated. */
export const listOf = (raw = ""): string[] =>
  raw
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

export const linesOf = (raw = ""): string[] =>
  raw
    .split("\n")
    .map((v) => v.trim())
    .filter(Boolean);

/** Labels of the choices stored in an account's meta, by value. */
export const metaLabels = (meta: Meta | undefined, key: string): Map<string, string> =>
  new Map(((meta?.[key] ?? []) as { value: string; label: string }[]).map((c) => [c.value, c.label]));

export function isWebAddress(raw: string): boolean {
  try {
    return /^https?:$/.test(new URL(raw.trim()).protocol);
  } catch {
    return false;
  }
}

// Reason: optionErrors checks these, so an MCP client sending "yes" gets an
// error instead of silently losing the setting.
const YES_NO = [
  { value: "true", label: "Yes" },
  { value: "false", label: "No" },
];
const check = (key: string, label: string, rest: Partial<OptionField> = {}): OptionField => ({
  key,
  label,
  type: "checkbox",
  choices: YES_NO,
  ...rest,
});

export const FIRST_COMMENT: OptionField = {
  key: "firstComment",
  label: "First comment",
  type: "textarea",
  help: "Posted as a reply/comment right after publishing.",
};

// ---------------------------------------------------------------- Telegram

export const TELEGRAM_OPTIONS: OptionField[] = [
  check("silent", "Send without a sound"),
  check("noPreview", "Hide the link preview"),
  check("spoiler", "Cover photos and videos until they're tapped"),
  check("protect", "Block forwarding and saving"),
];

/** Rules the general limits don't cover. */
export function telegramErrors(text: string, media: { kind: string; mime: string }[]): string[] {
  const errors: string[] = [];
  if (media.length && text.length > 1024) errors.push(`Telegram: ${text.length}/1024 characters with a photo or video`);
  if (media.length > 10) errors.push("Telegram: at most 10 photos and videos together");
  if (media.length > 1 && media.some((m) => m.mime === "image/gif")) errors.push("Telegram: a GIF has to be on its own");
  return errors;
}

// ---------------------------------------------------------------- Discord

export const DISCORD_OPTIONS: OptionField[] = [
  { key: "title", label: "Forum post title", type: "text", help: "Only for a forum channel, which needs one. Up to 100 characters." },
  check("ping", "Let @everyone, @here and role mentions notify people"),
  check("silent", "Send without a notification"),
  check("noPreview", "Hide link previews"),
];

/** Rules the general limits don't cover. */
export function discordErrors(options: Options, media: unknown[]): string[] {
  const errors: string[] = [];
  if (media.length > 10) errors.push("Discord: at most 10 images and videos together");
  if (codePoints(options.title ?? "") > 100) errors.push("Discord: Forum post title is over 100 characters");
  return errors;
}

// --------------------------------------------------- Google Business Profile

export const GOOGLE_BUSINESS_OPTIONS: OptionField[] = [
  {
    key: "button",
    label: "Button",
    type: "select",
    default: "none",
    choices: [
      { value: "none", label: "None" },
      { value: "BOOK", label: "Book" },
      { value: "ORDER", label: "Order online" },
      { value: "SHOP", label: "Buy" },
      { value: "LEARN_MORE", label: "Learn more" },
      { value: "SIGN_UP", label: "Sign up" },
      { value: "CALL", label: "Call now" },
    ],
  },
  { key: "buttonUrl", label: "Button link", type: "text", help: "For every button except Call now, which uses your profile's number." },
];

/** Rules the general limits don't cover. */
export function googleBusinessErrors(options: Options, media: { width: number | null; height: number | null }[]): string[] {
  const errors: string[] = [];
  const { button = "none", buttonUrl = "" } = options;
  const needsLink = button !== "none" && button !== "CALL";
  if (needsLink && !isWebAddress(buttonUrl)) errors.push("Google Business Profile: Button link must be a web address");
  if (button === "none" && buttonUrl.trim()) errors.push("Google Business Profile: pick a Button for the link");
  // Google's guideline for photos on a profile.
  if (media.some((m) => Math.min(m.width ?? 250, m.height ?? 250) < 250)) {
    errors.push("Google Business Profile: photos must be at least 250 pixels on each side");
  }
  return errors;
}

// ---------------------------------------------------------------- DeviantArt

const COMMAS = "Separate several with commas.";

export const DEVIANTART_OPTIONS: OptionField[] = [
  { key: "title", label: "Title", type: "text", required: true, help: "Up to 50 characters." },
  {
    key: "audience",
    label: "Who can see it",
    type: "select",
    default: "everyone",
    choices: [
      { value: "everyone", label: "Everyone" },
      { value: "subscribers", label: "Subscribers (finish on DeviantArt)" },
    ],
    help: "DeviantArt's API can't post to a tier. Subscribers saves a private draft in Sta.sh, and you pick the tier and submit it there.",
  },
  {
    key: "tiers",
    label: "Subscription tiers",
    type: "multi",
    choicesFromMeta: "tiers",
    help: "Only for Subscribers. Posty reminds you which tiers to pick on DeviantArt.",
  },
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
    key: "matureReasons",
    label: "Mature content reasons",
    type: "multi",
    choices: [
      { value: "nudity", label: "Nudity" },
      { value: "sexual", label: "Sexual themes" },
      { value: "gore", label: "Violence or gore" },
      { value: "language", label: "Strong language" },
      { value: "ideology", label: "Ideologically sensitive" },
    ],
  },
  check("aiGenerated", "AI-generated"),
  check("noAi", "Keep out of third-party AI datasets"),

  { key: "character", label: "Character", type: "text", section: "Deviation details", help: `Fan art or your own. ${COMMAS}` },
  { key: "object", label: "Object", type: "text", section: "Deviation details", help: COMMAS },
  { key: "model", label: "Model", type: "text", section: "Deviation details", help: `A DeviantArt username works too. ${COMMAS}` },
  { key: "artist", label: "Artist", type: "text", section: "Deviation details", help: `Artists you referenced. ${COMMAS}` },
  { key: "location", label: "Location", type: "text", section: "Deviation details" },

  { key: "galleries", label: "Gallery folders", type: "multi", choicesFromMeta: "galleries", section: "Gallery" },
  check("feature", "Show in Featured", { default: "true", section: "Gallery" }),
  {
    key: "groups",
    label: "Submit to groups",
    type: "textarea",
    section: "Gallery",
    help: "One per line, as Group / Folder.",
  },

  {
    key: "size",
    label: "Display size",
    type: "select",
    default: "0",
    section: "Display",
    // Reason: the current docs list only the numbers. These names are from
    // DeviantArt's 2023 docs.
    choices: [
      { value: "0", label: "Original" },
      ...[400, 600, 800, 900, 1024, 1280, 1600, 1920].map((px, i) => ({ value: String(i + 1), label: `${px} px` })),
    ],
    help: "Can't be bigger than the image.",
  },
  check("watermark", "Add a watermark", { section: "Display" }),
  check("allowComments", "Allow comments", { default: "true", section: "Display" }),
  check("allowDownload", "Offer the original as a free download", { section: "Display" }),

  {
    key: "license",
    label: "License",
    type: "select",
    default: "none",
    section: "License and source",
    choices: [
      { value: "none", label: "All rights reserved" },
      { value: "by", label: "CC BY" },
      { value: "by-sa", label: "CC BY-SA" },
      { value: "by-nd", label: "CC BY-ND" },
      { value: "by-nc", label: "CC BY-NC" },
      { value: "by-nc-sa", label: "CC BY-NC-SA" },
      { value: "by-nc-nd", label: "CC BY-NC-ND" },
    ],
  },
  {
    key: "originalUrl",
    label: "Source link",
    type: "text",
    section: "License and source",
    help: "Where the art was first posted, if it's already online.",
  },
];

/** Tags from the composer's free-text field, without any leading "#". */
export function deviantArtTags(raw = ""): string[] {
  return raw
    .split(/[\s,]+/)
    .map((tag) => tag.replace(/^#/, ""))
    .filter(Boolean);
}

/** [group, folder] for each "Group / Folder" line; folder is "" if missing. */
export const deviantArtGroups = (raw = ""): [string, string][] =>
  linesOf(raw).map((line) => {
    const [group, ...folder] = line.split("/");
    return [group.trim(), folder.join("/").trim()];
  });

/** Problems with a DeviantArt post's options. */
export function deviantArtErrors(options: Options, meta?: Meta): string[] {
  const errors: string[] = [];
  if ((options.title ?? "").length > 50) errors.push("title is over 50 characters");
  if (deviantArtTags(options.tags).some((tag) => !/^\w+$/.test(tag))) {
    errors.push("tags can use only letters, numbers and underscores");
  }
  const tiers = listOf(options.tiers).length > 0;
  if (options.audience === "subscribers") {
    if (!tiers) errors.push("pick at least one subscription tier");
  } else if (tiers) {
    // Reason: someone who picked a tier must not end up with a public post.
    errors.push("a tier needs Who can see it set to Subscribers");
  }
  if (listOf(options.matureReasons).length && (options.mature || "none") === "none") {
    errors.push("mature reasons need a mature content level");
  }
  const known = metaLabels(meta, "galleries");
  // Reason: premium folders aren't in the list, since nothing confirms that
  // publishing into one keeps the art locked.
  if (listOf(options.galleries).some((id) => !known.has(id))) {
    errors.push("choose gallery folders from this account's list");
  }
  if (deviantArtGroups(options.groups).some(([group, folder]) => !group || !folder)) {
    errors.push("write each group as Group / Folder");
  }
  if (options.originalUrl?.trim() && !isWebAddress(options.originalUrl)) {
    errors.push("source link must be a web address");
  }
  return errors.map((e) => `DeviantArt: ${e}`);
}

// -------------------------------------------------------------------- Fanvue

export const FANVUE_OPTIONS: OptionField[] = [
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
  check("teaser", "First file is the free teaser", {
    help: "Shown before a fan pays. Needs a price and at least one more file.",
  }),
  { key: "collections", label: "Collections", type: "multi", choicesFromMeta: "collections" },
  { key: "expiresAt", label: "Expires", type: "datetime", help: "Leave empty to keep the post up." },
  check("pin", "Pin to the top of the profile"),
  { ...FIRST_COMMENT, help: "Posted as a comment right after publishing. Up to 600 characters." },

  { key: "pollQuestion", label: "Question", type: "text", section: "Poll", help: "A post with a poll can't have a price." },
  {
    key: "pollType",
    label: "Answers are",
    type: "select",
    default: "text",
    section: "Poll",
    choices: [
      { value: "text", label: "Text" },
      { value: "image", label: "This post's images (2 to 4)" },
    ],
  },
  {
    key: "pollAnswers",
    label: "Answers",
    type: "textarea",
    section: "Poll",
    help: "2 to 4, one per line, up to 30 characters. Start a line with an emoji to use it as the icon.",
  },
  {
    key: "pollDuration",
    label: "Open for",
    type: "select",
    default: "24h",
    section: "Poll",
    choices: [
      { value: "1h", label: "1 hour" },
      { value: "24h", label: "24 hours" },
      { value: "3d", label: "3 days" },
      { value: "7d", label: "7 days" },
      { value: "open", label: "Until you close it" },
    ],
  },
  check("pollHeader", "Show the first image above the poll", { section: "Poll" }),
];

/** A Fanvue price in cents, from dollars like "9.99" or "$9". Null if it isn't one. */
export function fanvueCents(raw = ""): number | null {
  const m = raw.trim().match(/^\$?(\d+(?:\.\d{1,2})?)$/);
  return m ? Math.round(Number(m[1]) * 100) : null;
}

/** Poll answers, one per line. A leading emoji becomes the answer's icon. */
export const fanvueAnswers = (raw = ""): { text: string; emoji?: string }[] =>
  linesOf(raw).map((line) => {
    const [first, rest] = splitGrapheme(line);
    const isEmoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(first);
    return isEmoji && rest.trim() ? { emoji: first, text: rest.trim() } : { text: line };
  });

export const hasFanvuePoll = (o: Options): boolean =>
  Boolean(o.pollQuestion?.trim() || o.pollAnswers?.trim()) || o.pollType === "image" || o.pollHeader === "true";

function fanvuePollErrors(options: Options, media: Kinds): string[] {
  const errors: string[] = [];
  const question = options.pollQuestion?.trim() ?? "";
  if (options.price?.trim()) errors.push("a poll can't have a price");
  if (!question) errors.push("a poll needs a question");
  if (codePoints(question) > 300) errors.push("poll question is over 300 characters");
  if (options.pollType === "image") {
    if (options.pollAnswers?.trim() || options.pollHeader === "true") {
      errors.push("an image poll's answers are its images, so leave the answers and header empty");
    }
    if (media.length < 2 || media.length > 4 || media.some((m) => m.kind !== "image")) {
      errors.push("an image poll needs 2 to 4 images and no video");
    }
    return errors;
  }
  const answers = fanvueAnswers(options.pollAnswers);
  if (answers.length < 2 || answers.length > 4) errors.push("a poll needs 2 to 4 answers, one per line");
  if (answers.some((a) => codePoints(a.text) > 30)) errors.push("poll answers can be up to 30 characters");
  if (options.pollHeader === "true" && media[0]?.kind !== "image") {
    errors.push("the poll's header needs an image first");
  }
  return errors;
}

/** Problems with a Fanvue post's options. `at` is when it goes out. */
export function fanvueErrors(options: Options, media: Kinds, at = Date.now()): string[] {
  const errors: string[] = [];
  const priced = Boolean(options.price?.trim());
  const cents = fanvueCents(options.price);
  if (priced && cents === null) errors.push("price must be in dollars, like 9.99");
  if (cents !== null && cents < 300) errors.push("price must be at least $3.00");
  if (priced && !media.length) errors.push("a price needs an image or video");
  if (options.teaser === "true") {
    if (!priced) errors.push("a teaser needs a price");
    if (media.length < 2) errors.push("a teaser needs at least one more file");
  }
  if (codePoints(options.firstComment?.trim() ?? "") > 600) errors.push("first comment is over 600 characters");
  const expires = options.expiresAt?.trim();
  if (expires) {
    // Reason: without a timezone the server would read it as its own.
    if (!/T.*(Z|[+-]\d\d:\d\d)$/.test(expires) || Number.isNaN(Date.parse(expires))) {
      errors.push("expiry must be a date and time with a timezone");
    } else if (Date.parse(expires) <= at) {
      errors.push("the post must expire after it goes out");
    }
  }
  if (hasFanvuePoll(options)) errors.push(...fanvuePollErrors(options, media));
  return errors.map((e) => `Fanvue: ${e}`);
}

// ------------------------------------------------------------------------- X

export const X_OPTIONS: OptionField[] = [
  {
    key: "replySettings",
    label: "Who can reply",
    type: "select",
    default: "everyone",
    choices: [
      { value: "everyone", label: "Everyone" },
      { value: "following", label: "Accounts you follow" },
      { value: "verified", label: "Verified accounts" },
      { value: "subscribers", label: "Subscribers" },
      { value: "mentionedUsers", label: "Only accounts you mention" },
    ],
  },
  check("subscribersOnly", "Subscribers only", { help: "Covers the whole thread. Needs Subscriptions turned on for your X account." }),
  check("madeWithAi", "Contains AI-generated media"),
  check("paidPartnership", "Paid partnership"),
  FIRST_COMMENT,

  {
    key: "pollChoices",
    label: "Choices",
    type: "textarea",
    section: "Poll",
    help: "2 to 4, one per line, up to 25 characters. A poll can't have images or video.",
  },
  {
    key: "pollDuration",
    label: "Open for",
    type: "select",
    default: "1440",
    section: "Poll",
    // ponytail: presets only; X takes any number of minutes from 5 to 10080.
    choices: [
      { value: "5", label: "5 minutes" },
      { value: "30", label: "30 minutes" },
      { value: "60", label: "1 hour" },
      { value: "360", label: "6 hours" },
      { value: "720", label: "12 hours" },
      { value: "1440", label: "1 day" },
      { value: "4320", label: "3 days" },
      { value: "10080", label: "7 days" },
    ],
  },

  {
    key: "community",
    label: "Community",
    type: "text",
    section: "Community",
    help: "Its URL or ID, e.g. https://x.com/i/communities/123. You must be a member.",
  },
  check("shareWithFollowers", "Also share with followers", { section: "Community" }),

  {
    key: "tagUsers",
    label: "Tag people",
    type: "text",
    section: "More",
    help: "Up to 10 @usernames. Needs an image. X charges about $0.01 to look up each person.",
  },
  { key: "placeId", label: "Place ID", type: "text", section: "More", help: "An X place ID. Location must be on in your X settings." },
  {
    key: "messageLink",
    label: "Message button link",
    type: "text",
    section: "More",
    help: "Adds a button that opens a direct message, e.g. https://x.com/messages/compose?recipient_id=123.",
  },
  {
    key: "clipUrl",
    label: "Clip from a post",
    type: "text",
    section: "More",
    help: "The URL of a post with one video longer than 2 minutes. Can't be combined with media, a poll or a message button.",
  },
  { key: "clipStart", label: "Clip start (seconds)", type: "text", section: "More" },
  { key: "clipEnd", label: "Clip end (seconds)", type: "text", section: "More", help: "5 to 60 seconds after the start." },
];

const numericId = (raw: string | undefined, path: string): string | null =>
  raw?.trim().match(new RegExp(`^(?:https?://\\S+/${path}/)?(\\d{1,19})(?:[/?#]\\S*)?$`))?.[1] ?? null;

/** The id in a community URL, or the id itself. */
export const xCommunityId = (raw?: string) => numericId(raw, "communities");
/** The id in a post URL, or the id itself. */
export const xPostId = (raw?: string) => numericId(raw, "status");

export const xUsernames = (raw = ""): string[] =>
  raw
    .split(/[\s,]+/)
    .map((u) => u.replace(/^@/, ""))
    .filter(Boolean);

/** Problems with an X post's options. They're all for a thread's first part. */
export function xErrors(options: Options, media: Kinds): string[] {
  const errors: string[] = [];
  const choices = linesOf(options.pollChoices);
  const messageLink = options.messageLink?.trim();
  if (options.clipUrl?.trim() || options.clipStart?.trim() || options.clipEnd?.trim()) {
    const [start, end] = [options.clipStart, options.clipEnd].map((s) => (/^\d+$/.test(s?.trim() ?? "") ? Number(s) : NaN));
    if (!xPostId(options.clipUrl)) errors.push("a clip needs the URL of a post");
    else if (!(end - start >= 5 && end - start <= 60)) {
      errors.push("a clip needs a start and end in seconds, 5 to 60 apart");
    }
    if (media.length || choices.length || messageLink) {
      errors.push("a clip can't be combined with media, a poll or a message button");
    }
  } else if (choices.length) {
    if (choices.length < 2 || choices.length > 4) errors.push("a poll needs 2 to 4 choices, one per line");
    if (choices.some((c) => codePoints(c) > 25)) errors.push("poll choices can be up to 25 characters");
    if (media.length) errors.push("a poll can't have images or video");
  }
  const tagged = xUsernames(options.tagUsers);
  if (tagged.length > 10 || tagged.some((u) => !/^\w{1,15}$/.test(u))) {
    errors.push("tag up to 10 people by @username");
  }
  if (tagged.length && !media.some((m) => m.kind === "image")) errors.push("tagging people needs an image");
  const community = options.community?.trim();
  if (community && !xCommunityId(community)) errors.push("community must be its URL or ID");
  if (options.shareWithFollowers === "true") {
    if (!community) errors.push("sharing with followers needs a community");
    if (options.subscribersOnly === "true") {
      errors.push("a subscribers-only post can't be shared with all followers");
    }
  }
  if (messageLink && !isWebAddress(messageLink)) errors.push("message button link must be a web address");
  return errors.map((e) => `X: ${e}`);
}
