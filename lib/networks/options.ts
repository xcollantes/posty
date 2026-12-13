// Client-safe composer options for DeviantArt, Fanvue and X, with the rules
// between them. The publishers run the same rules again before posting.
import type { OptionField } from "./catalog";

type Options = Record<string, string>;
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

function isWebAddress(raw: string): boolean {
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
