import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bearerOk, keyFor, open, readKey, seal, sign, unsign } from "@/lib/crypto";
import { MEDIA_NAME_RE, parseRange } from "@/lib/media";
import { findFacets } from "@/lib/networks/bluesky";
import { type MediaLike, NETWORKS, optionErrors, safeMeta, validatePart, xenforoTarget } from "@/lib/networks/catalog";
import { fanvueAnswers, fanvueCents } from "@/lib/networks/options";
import { nextFreeSlot } from "@/lib/queue";
import { applyStyle, countWithUrls, graphemes, threadsCount, toPlain } from "@/lib/text";

describe("unicode styles", () => {
  it("bolds letters and digits and round-trips", () => {
    const bold = applyStyle("Hi 42!", "bold");
    expect(bold).toBe("𝗛𝗶 𝟰𝟮!");
    expect(toPlain(bold)).toBe("Hi 42!");
  });
  it("restyles instead of stacking", () => {
    expect(applyStyle(applyStyle("abc", "bold"), "italic")).toBe(applyStyle("abc", "italic"));
  });
  it("leaves digits alone for italic (no italic digits exist)", () => {
    expect(applyStyle("a1", "italic")).toBe("𝘢1");
  });
});

describe("counters", () => {
  it("counts a family emoji as one grapheme", () => {
    expect(graphemes("👨‍👩‍👧 hi")).toBe(4);
  });
  it("weights URLs for Mastodon", () => {
    expect(countWithUrls("see https://example.com/a/very/long/path", 23)).toBe(4 + 23);
  });
  it("weights X URLs at 23 and emoji at 2", () => {
    expect(NETWORKS.x.count("https://example.com/" + "x".repeat(100))).toBe(23);
    expect(NETWORKS.x.count("😀")).toBe(2);
  });
  it("counts Threads emoji by UTF-8 bytes", () => {
    expect(threadsCount("a😀")).toBe(1 + 4);
  });
});

describe("queue", () => {
  const tz = "America/New_York";
  it("keeps wall-clock time across the DST change", () => {
    // DST starts Sun 2026-03-08. 09:00 EDT = 13:00Z (it would be 14:00Z in EST).
    const at = nextFreeSlot([{ dayOfWeek: 0, time: "09:00" }], [], tz, new Date("2026-03-07T12:00:00Z"));
    expect(at?.toISOString()).toBe("2026-03-08T13:00:00.000Z");
  });
  it("skips taken and past slots", () => {
    const now = new Date("2026-11-02T15:00:00Z"); // Mon 10:00 EST
    const slots = [
      { dayOfWeek: 1, time: "09:00" }, // already past today
      { dayOfWeek: 1, time: "12:00" },
      { dayOfWeek: 2, time: "09:00" },
    ];
    const taken = [new Date("2026-11-02T17:00:00Z")]; // Mon 12:00 EST
    expect(nextFreeSlot(slots, taken, tz, now)?.toISOString()).toBe("2026-11-03T14:00:00.000Z");
  });
  it("returns null without slots", () => {
    expect(nextFreeSlot([], [], tz)).toBeNull();
  });
});

describe("crypto", () => {
  it("seals and opens only with the same key and AAD", () => {
    const key = keyFor("wrap");
    const sealed = seal(key, "secret-token", "token:x:1:access");
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain("secret-token");
    expect(open(key, sealed, "token:x:1:access")).toBe("secret-token");
    expect(() => open(key, sealed, "token:x:2:access")).toThrow();
    expect(() => open(keyFor("cookie"), sealed, "token:x:1:access")).toThrow();
    expect(() => open(key, sealed.slice(3), "token:x:1:access")).toThrow(/v1/);
  });
  it("refuses a short key file without printing it", () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "posty-key-")), "app_key");
    writeFileSync(file, "short-secret-value");
    expect(() => readKey(file)).toThrow(/at least 32/);
    expect(() => readKey(file)).not.toThrow(/short-secret-value/);
    expect(() => readKey(`${file}.missing`)).toThrow(/Can't read/);
  });
  it("rejects tampered and expired signed payloads", () => {
    const token = sign({ a: 1 }, 60);
    expect(unsign<{ a: number }>(token)?.a).toBe(1);
    expect(unsign(token.slice(0, -2) + "xx")).toBeNull();
    expect(unsign(sign({ a: 1 }, -1))).toBeNull();
  });
  it("checks MCP bearer tokens and fails closed", () => {
    expect(bearerOk("Bearer s3cret", "s3cret")).toBe(true);
    expect(bearerOk("bearer s3cret", "s3cret")).toBe(true);
    expect(bearerOk("Bearer wrong", "s3cret")).toBe(false);
    expect(bearerOk("Bearer s3cret-but-longer", "s3cret")).toBe(false);
    expect(bearerOk("s3cret", "s3cret")).toBe(false);
    expect(bearerOk(null, "s3cret")).toBe(false);
    expect(bearerOk("Bearer ", "")).toBe(false);
    expect(bearerOk("Bearer x", undefined)).toBe(false);
  });
});

describe("media", () => {
  it("only accepts generated names", () => {
    expect(MEDIA_NAME_RE.test("0b6a3c1e-1111-4222-8333-944455556666.jpg")).toBe(true);
    expect(MEDIA_NAME_RE.test("0b6a3c1e-1111-4222-8333-944455556666.ig.jpg")).toBe(true);
    expect(MEDIA_NAME_RE.test("../etc/passwd")).toBe(false);
    expect(MEDIA_NAME_RE.test("0b6a3c1e-1111-4222-8333-944455556666.html")).toBe(false);
  });
  it("parses Range headers", () => {
    expect(parseRange(null, 100)).toBeNull();
    expect(parseRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=0-999", 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=200-300", 100)).toBe("invalid");
    expect(parseRange("items=0-1", 100)).toBe("invalid");
  });
});

describe("bluesky facets", () => {
  it("uses UTF-8 byte offsets", () => {
    const text = "😀 hi #café https://example.com @alice.bsky.social";
    const facets = findFacets(text);
    const bytes = new TextEncoder().encode(text);
    const slice = (f: { byteStart: number; byteEnd: number }) =>
      new TextDecoder().decode(bytes.slice(f.byteStart, f.byteEnd));
    expect(facets.map((f) => [f.kind, slice(f)])).toEqual([
      ["link", "https://example.com"],
      ["tag", "#café"],
      ["mention", "@alice.bsky.social"],
    ]);
    expect(facets.find((f) => f.kind === "tag")?.value).toBe("café");
  });
  it("drops trailing punctuation from links", () => {
    expect(findFacets("go to https://example.com/x.")[0].value).toBe("https://example.com/x");
  });
});

describe("validation", () => {
  const img = (w: number, h: number) => ({ kind: "image" as const, mime: "image/png", width: w, height: h });
  it("requires media on Instagram and checks aspect ratio", () => {
    expect(validatePart("instagram", { text: "hi", media: [] }, {})).toContain("Instagram: needs an image or video");
    expect(validatePart("instagram", { text: "hi", media: [img(1000, 2000)] }, { type: "feed" })).toContain(
      "Instagram: feed images must be between 4:5 and 1.91:1",
    );
    expect(validatePart("instagram", { text: "hi", media: [img(1080, 1350)] }, { type: "feed" })).toEqual([]);
  });
  it("enforces X limits", () => {
    expect(validatePart("x", { text: "a".repeat(281), media: [] }, {})[0]).toMatch(/281\/280/);
    expect(validatePart("x", { text: "a".repeat(281), media: [] }, {}, { subscriptionType: "Premium" })).toEqual([]);
  });
  it("requires a Pinterest board", () => {
    expect(validatePart("pinterest", { text: "", media: [img(100, 100)] }, {})).toContain("Pinterest: Board is required");
  });
  it("checks DeviantArt media, title and tags", () => {
    const da = (options: Record<string, string>, media = [img(100, 100)]) =>
      validatePart("deviantart", { text: "hi", media }, options);
    expect(da({ title: "Art", tags: "#art, my_tag" })).toEqual([]);
    expect(da({ title: "Art" }, [])).toContain("DeviantArt: needs an image or video");
    expect(da({})).toContain("DeviantArt: Title is required");
    expect(da({ title: "a".repeat(51) })).toContain(
      "DeviantArt: title is over 50 characters",
    );
    expect(da({ title: "Art", tags: "sci-fi" })).toContain(
      "DeviantArt: tags can use only letters, numbers and underscores",
    );
  });
  it("takes one image or one video on DeviantArt", () => {
    const video = { kind: "video" as const, mime: "video/mp4", width: 1920, height: 1080 };
    const da = (media: MediaLike[]) => validatePart("deviantart", { text: "hi", media }, { title: "Art" });
    expect(da([video])).toEqual([]);
    expect(da([video, video])).toEqual(["DeviantArt: at most 1 video"]);
    expect(da([img(100, 100), video])).toEqual(["DeviantArt: can't mix images and video"]);
  });
  it("rejects a DeviantArt AI label that wouldn't be applied", () => {
    expect(optionErrors("deviantart", { aiGenerated: "yes" })).toEqual([
      "DeviantArt: aiGenerated must be one of true, false",
    ]);
    expect(
      optionErrors("deviantart", {
        title: "Art",
        tags: "art",
        mature: "strict",
        aiGenerated: "false",
      }),
    ).toEqual([]);
  });
  it("reads Fanvue prices as cents", () => {
    expect(["9.99", "$9.99", " 3 ", "4.1", "19.99"].map(fanvueCents)).toEqual([999, 999, 300, 410, 1999]);
    expect(["", "9,99", "abc", "-5", "9.999", "1e3"].map(fanvueCents)).toEqual([null, null, null, null, null, null]);
  });
  it("checks Fanvue price, teaser and comment", () => {
    const one = [img(100, 100)];
    const two = [img(100, 100), img(100, 100)];
    const fv = (options: Record<string, string>, media = one) =>
      validatePart("fanvue", { text: "hi", media }, options);
    expect(fv({}, [])).toEqual([]);
    expect(fv({ price: "9.99" })).toEqual([]);
    expect(fv({ price: "9.99", teaser: "true" }, two)).toEqual([]);
    expect(fv({ price: "9,99" })).toEqual(["Fanvue: price must be in dollars, like 9.99"]);
    expect(fv({ price: "2.99" })).toEqual(["Fanvue: price must be at least $3.00"]);
    expect(fv({ price: "0" })).toEqual(["Fanvue: price must be at least $3.00"]);
    expect(fv({ price: "5" }, [])).toEqual(["Fanvue: a price needs an image or video"]);
    expect(fv({ teaser: "true" }, two)).toEqual(["Fanvue: a teaser needs a price"]);
    expect(fv({ price: "5", teaser: "true" })).toEqual(["Fanvue: a teaser needs at least one more file"]);
    expect(fv({ firstComment: "a".repeat(601) })).toEqual(["Fanvue: first comment is over 600 characters"]);
    expect(optionErrors("fanvue", { audience: "everyone", teaser: "yes" })).toHaveLength(2);
  });
  it("checks every value of a multiple choice option", () => {
    expect(optionErrors("deviantart", { matureReasons: "nudity,gore" })).toEqual([]);
    expect(optionErrors("deviantart", { matureReasons: "" })).toEqual([]);
    expect(optionErrors("deviantart", { matureReasons: "nudity,nope" })).toEqual([
      "DeviantArt: matureReasons must be one or more of nudity, sexual, gore, language, ideology",
    ]);
  });
  it("shows folders, tiers and collections but no other account data", () => {
    const meta = { galleries: [1], tiers: [2], collections: [3], appPasswordEnc: "v1.secret" };
    expect(safeMeta(meta)).toEqual({ galleries: [1], tiers: [2], collections: [3] });
  });
  it("checks DeviantArt mature reasons, folders, groups and source link", () => {
    const meta = { galleries: [{ value: "F1", label: "Sketches" }] };
    const da = (options: Record<string, string>) =>
      validatePart("deviantart", { text: "hi", media: [img(100, 100)] }, { title: "Art", ...options }, meta);
    expect(da({ mature: "strict", matureReasons: "nudity" })).toEqual([]);
    expect(da({ mature: "none", matureReasons: "nudity" })).toEqual([
      "DeviantArt: mature reasons need a mature content level",
    ]);
    expect(da({ galleries: "F1" })).toEqual([]);
    expect(da({ galleries: "F1,PREMIUM" })).toEqual([
      "DeviantArt: choose gallery folders from this account's list",
    ]);
    expect(da({ groups: "OC-Club / Featured\n\nArtists / New / Old" })).toEqual([]);
    expect(da({ groups: "OC-Club" })).toEqual(["DeviantArt: write each group as Group / Folder"]);
    expect(da({ originalUrl: "https://example.com/art" })).toEqual([]);
    expect(da({ originalUrl: "javascript:alert(1)" })).toEqual(["DeviantArt: source link must be a web address"]);
  });
  it("never lets a DeviantArt tier be picked on a public post", () => {
    const da = (options: Record<string, string>) =>
      validatePart("deviantart", { text: "hi", media: [img(100, 100)] }, { title: "Art", ...options });
    expect(da({ audience: "subscribers", tiers: "T1" })).toEqual([]);
    expect(da({ audience: "subscribers" })).toEqual(["DeviantArt: pick at least one subscription tier"]);
    const everyone: Record<string, string>[] = [{}, { audience: "everyone" }];
    for (const audience of everyone) {
      expect(da({ ...audience, tiers: "T1" })).toEqual([
        "DeviantArt: a tier needs Who can see it set to Subscribers",
      ]);
    }
  });
  it("needs a Patreon audience, and tiers only with Selected tiers", () => {
    const meta = { tiers: [{ value: "11", label: "Gold ($5.00)" }] };
    const pt = (options: Record<string, string>) =>
      validatePart("patreon", { text: "hi", media: [] }, { title: "Post", ...options }, meta);
    expect(pt({ audience: "public" })).toEqual([]);
    expect(pt({ audience: "paid" })).toEqual([]);
    expect(pt({ audience: "tiers", tiers: "11" })).toEqual([]);
    expect(pt({})).toEqual(["Patreon: Who can see it is required"]);
    expect(pt({ audience: "tiers" })).toEqual(["Patreon: pick at least one tier"]);
    expect(pt({ audience: "tiers", tiers: "11,99" })).toEqual(["Patreon: choose tiers from this account's list"]);
    for (const audience of ["public", "paid"]) {
      expect(pt({ audience, tiers: "11" })).toEqual(["Patreon: tiers need Who can see it set to Selected tiers"]);
    }
    expect(pt({ audience: "public", embedUrl: "https://example.com/v" })).toEqual([]);
    expect(pt({ audience: "public", embedUrl: "javascript:alert(1)" })).toEqual([
      "Patreon: the link to embed must be a web address",
    ]);
    expect(optionErrors("patreon", { audience: "everyone" })).toEqual([
      "Patreon: audience must be one of public, paid, tiers",
    ]);
  });
  it("needs a SubscribeStar audience, and tiers only with Selected tiers", () => {
    const meta = { tiers: [{ value: "Gold", label: "Gold" }] };
    const ss = (options: Record<string, string>) => validatePart("subscribestar", { text: "hi", media: [] }, options, meta);
    expect(ss({ audience: "public", tags: "art, sketch" })).toEqual([]);
    expect(ss({ audience: "tiers", tiers: "Gold" })).toEqual([]);
    expect(ss({})).toEqual(["SubscribeStar: Who can see it is required"]);
    expect(ss({ audience: "tiers" })).toEqual(["SubscribeStar: pick at least one tier"]);
    expect(ss({ audience: "tiers", tiers: "Gold,Old" })).toEqual(["SubscribeStar: choose tiers from this account's list"]);
    expect(ss({ audience: "public", tiers: "Gold" })).toEqual([
      "SubscribeStar: tiers need Who can see it set to Selected tiers",
    ]);
    expect(optionErrors("subscribestar", { audience: "paid" })).toEqual([
      "SubscribeStar: audience must be one of public, tiers",
    ]);
  });
  it("reads Fanvue poll answers with their emoji", () => {
    expect(fanvueAnswers("🔥 Red\n\n Blue \n👩‍🎨Studio\n🇫🇷 France\n100%")).toEqual([
      { emoji: "🔥", text: "Red" },
      { text: "Blue" },
      { emoji: "👩‍🎨", text: "Studio" },
      { emoji: "🇫🇷", text: "France" },
      { text: "100%" },
    ]);
    expect(fanvueAnswers("🔥")).toEqual([{ text: "🔥" }]);
  });
  it("checks Fanvue polls", () => {
    const one = [img(100, 100)];
    const video = { kind: "video" as const, mime: "video/mp4", width: 1, height: 1 };
    const fv = (options: Record<string, string>, media: (typeof one[0] | typeof video)[] = []) =>
      validatePart("fanvue", { text: "hi", media }, { pollType: "text", pollDuration: "24h", ...options });
    const poll = { pollQuestion: "Which?", pollAnswers: "a\nb" };
    expect(fv({})).toEqual([]);
    expect(fv(poll)).toEqual([]);
    expect(fv({ ...poll, price: "5" }, one)).toEqual(["Fanvue: a poll can't have a price"]);
    expect(fv({ pollAnswers: "a\nb" })).toEqual(["Fanvue: a poll needs a question"]);
    expect(fv({ ...poll, pollQuestion: "a".repeat(301) })).toEqual(["Fanvue: poll question is over 300 characters"]);
    for (const pollAnswers of ["", "a", "a\nb\nc\nd\ne"]) {
      expect(fv({ ...poll, pollAnswers })).toEqual(["Fanvue: a poll needs 2 to 4 answers, one per line"]);
    }
    expect(fv({ ...poll, pollAnswers: `a\n${"b".repeat(31)}` })).toEqual([
      "Fanvue: poll answers can be up to 30 characters",
    ]);
    expect(fv({ ...poll, pollHeader: "true" }, one)).toEqual([]);
    expect(fv({ ...poll, pollHeader: "true" }, [video])).toEqual(["Fanvue: the poll's header needs an image first"]);

    const images = { pollQuestion: "Which?", pollType: "image" };
    expect(fv(images, [...one, ...one])).toEqual([]);
    expect(fv(images, one)).toEqual(["Fanvue: an image poll needs 2 to 4 images and no video"]);
    expect(fv(images, [...one, ...one, video])).toEqual(["Fanvue: an image poll needs 2 to 4 images and no video"]);
    expect(fv({ ...images, pollAnswers: "a\nb" }, [...one, ...one])).toEqual([
      "Fanvue: an image poll's answers are its images, so leave the answers and header empty",
    ]);
  });
  it("checks a Fanvue expiry against when the post goes out", () => {
    const hour = 3_600_000;
    const inHours = (n: number) => new Date(Date.now() + n * hour).toISOString();
    const fv = (expiresAt: string, at?: number) =>
      validatePart("fanvue", { text: "hi", media: [] }, { expiresAt }, undefined, { at });
    expect(fv(inHours(2))).toEqual([]);
    expect(fv(inHours(-2))).toEqual(["Fanvue: the post must expire after it goes out"]);
    expect(fv(inHours(2), Date.now() + 3 * hour)).toEqual(["Fanvue: the post must expire after it goes out"]);
    for (const bad of ["soon", "2099-01-01T10:00", "2099-01-01"]) {
      expect(fv(bad)).toEqual(["Fanvue: expiry must be a date and time with a timezone"]);
    }
  });
  it("checks X polls, clips, tags and communities on the first part only", () => {
    const x = (options: Record<string, string>, media: ReturnType<typeof img>[] = [], first?: boolean) =>
      validatePart("x", { text: "hi", media }, options, undefined, { first });
    const one = [img(100, 100)];
    expect(x({ replySettings: "everyone", pollDuration: "1440" }, one)).toEqual([]);

    expect(x({ pollChoices: "a\nb" })).toEqual([]);
    expect(x({ pollChoices: "a" })).toEqual(["X: a poll needs 2 to 4 choices, one per line"]);
    expect(x({ pollChoices: `a\n${"b".repeat(26)}` })).toEqual(["X: poll choices can be up to 25 characters"]);
    expect(x({ pollChoices: "a\nb" }, one)).toEqual(["X: a poll can't have images or video"]);
    expect(x({ pollChoices: "a\nb" }, one, false)).toEqual([]);

    const clip = { clipUrl: "https://x.com/me/status/123", clipStart: "10", clipEnd: "40" };
    expect(x(clip)).toEqual([]);
    expect(x({ clipStart: "10" })).toEqual(["X: a clip needs the URL of a post"]);
    expect(x({ ...clip, clipUrl: "https://example.com" })).toEqual(["X: a clip needs the URL of a post"]);
    for (const clipEnd of ["", "12", "71", "abc"]) {
      expect(x({ ...clip, clipEnd })).toEqual(["X: a clip needs a start and end in seconds, 5 to 60 apart"]);
    }
    const alone = ["X: a clip can't be combined with media, a poll or a message button"];
    expect(x(clip, one)).toEqual(alone);
    expect(x({ ...clip, pollChoices: "a\nb" })).toEqual(alone);
    expect(x({ ...clip, messageLink: "https://x.com/messages/compose?recipient_id=1" })).toEqual(alone);

    expect(x({ tagUsers: "@ava, ben" }, one)).toEqual([]);
    expect(x({ tagUsers: "@ava" })).toEqual(["X: tagging people needs an image"]);
    expect(x({ tagUsers: "not-a-name" }, one)).toEqual(["X: tag up to 10 people by @username"]);
    expect(x({ tagUsers: "a b c d e f g h i j k" }, one)).toEqual(["X: tag up to 10 people by @username"]);

    expect(x({ community: "https://x.com/i/communities/99", shareWithFollowers: "true" })).toEqual([]);
    expect(x({ community: "99" })).toEqual([]);
    expect(x({ community: "artists" })).toEqual(["X: community must be its URL or ID"]);
    expect(x({ shareWithFollowers: "true" })).toEqual(["X: sharing with followers needs a community"]);
    expect(x({ messageLink: "dm me" })).toEqual(["X: message button link must be a web address"]);
  });
  it("won't share an X subscriber post with all followers", () => {
    expect(
      validatePart("x", { text: "hi", media: [] }, {
        community: "99",
        shareWithFollowers: "true",
        subscribersOnly: "true",
      }),
    ).toEqual(["X: a subscribers-only post can't be shared with all followers"]);
  });
  it("reads XenForo thread and forum URLs", () => {
    expect(xenforoTarget("https://www.forum.example.com/threads/hello-2.0-world.123/page-4")).toEqual({
      kind: "thread",
      id: "123",
      host: "forum.example.com",
    });
    expect(xenforoTarget("https://forum.example.com/threads/hello.123/post-456")?.id).toBe("123");
    expect(xenforoTarget("https://forum.example.com/index.php?threads/hello.123/")?.id).toBe("123");
    expect(xenforoTarget("https://forum.example.com/forums/art.7/")).toMatchObject({ kind: "forum", id: "7" });
    expect(xenforoTarget("https://forum.example.com/posts/456/")).toBeNull();
    expect(xenforoTarget("not a url")).toBeNull();
  });
  it("checks where a XenForo post goes", () => {
    const meta = { forumUrl: "https://forum.example.com" };
    const xf = (options: Record<string, string>) => validatePart("xenforo", { text: "hi", media: [] }, options, meta);
    expect(xf({ target: "https://forum.example.com/threads/hello.123/" })).toEqual([]);
    expect(xf({})).toContain("XenForo forum: Post to is required");
    expect(xf({ target: "https://forum.example.com/members/me.1/" })).toContain(
      "XenForo forum: Post to must be a thread or forum URL",
    );
    expect(xf({ target: "https://other.example.com/threads/hello.123/" })).toContain(
      "XenForo forum: Post to must be a URL on forum.example.com",
    );
    expect(xf({ target: "https://forum.example.com/forums/art.7/" })).toContain(
      "XenForo forum: a new thread needs a title",
    );
    expect(xf({ target: "https://forum.example.com/forums/art.7/", title: "New" })).toEqual([]);
    expect(xf({ target: "https://forum.example.com/forums/art.7/", title: "a".repeat(151) })).toContain(
      "XenForo forum: title is over 150 characters",
    );
    expect(validatePart("xenforo", { text: "hi", media: [{ kind: "image", mime: "image/webp", width: 1, height: 1 }] }, {
      target: "https://forum.example.com/threads/hello.123/",
    }, meta)).toContain("XenForo forum: unsupported image type");
  });
});
