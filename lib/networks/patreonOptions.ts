// Client-safe composer options for Patreon and the rules between them. Posty
// can't post there, so these are what you'll set in Patreon's own editor.
import type { OptionField } from "./catalog";
import { isWebAddress, listOf, metaLabels } from "./options";

export const PATREON_OPTIONS: OptionField[] = [
  { key: "title", label: "Title", type: "text", required: true },
  {
    key: "audience",
    label: "Who can see it",
    type: "select",
    // Reason: no default, so work for paying members can't go public by accident.
    required: true,
    choices: [
      { value: "public", label: "Everyone" },
      { value: "paid", label: "All paid members" },
      { value: "tiers", label: "Selected tiers" },
    ],
  },
  {
    key: "tiers",
    label: "Tiers",
    type: "multi",
    choicesFromMeta: "tiers",
    help: "Only for Selected tiers.",
  },
  { key: "tags", label: "Tags", type: "text", help: "Separate several with commas." },
  {
    key: "previewText",
    label: "Preview text",
    type: "textarea",
    help: "What people who can't open the post see.",
  },
  { key: "embedUrl", label: "Video or link to embed", type: "text" },
];

/** Problems with a Patreon post's options. */
export function patreonErrors(
  options: Record<string, string>,
  meta?: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  const tiers = listOf(options.tiers);
  const known = metaLabels(meta, "tiers");
  if (options.audience === "tiers") {
    if (!tiers.length) errors.push("pick at least one tier");
    else if (tiers.some((id) => !known.has(id))) {
      errors.push("choose tiers from this account's list");
    }
  } else if (tiers.length) {
    // Reason: someone who picked a tier must not end up with a wider audience.
    errors.push("tiers need Who can see it set to Selected tiers");
  }
  if (options.embedUrl?.trim() && !isWebAddress(options.embedUrl)) {
    errors.push("the link to embed must be a web address");
  }
  return errors.map((e) => `Patreon: ${e}`);
}
