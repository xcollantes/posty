// Client-safe composer options for DeviantArt, Fanvue and X, with the rules
// between them. The publishers run the same rules again before posting.
/** Values of a `multi` option, which is stored comma-separated. */
export const listOf = (raw = ""): string[] =>
  raw
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
