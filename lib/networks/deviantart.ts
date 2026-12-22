import { openAsBlob } from "node:fs";
import path from "node:path";
import { pkceChallenge } from "@/lib/crypto";
import { saveUpload } from "@/lib/media";
import { appCreds, decryptFor, tokenAad } from "@/lib/vault";
import { NETWORKS, optionErrors } from "./catalog";
import {
  deviantArtErrors,
  deviantArtGroups,
  deviantArtTags,
  listOf,
  metaLabels,
} from "./options";
import {
  fetchJson,
  type FetchOptions,
  NetworkError,
  secondsFromNow,
  url,
} from "./http";
import type { Account, Network, PublishResult, TokenSet } from "./types";

const OAUTH = "https://www.deviantart.com/oauth2";
const API = "https://www.deviantart.com/api/v1/oauth2";
const SCOPES = "basic user browse stash publish";
/** Starts the id of a draft left in Sta.sh, which isn't a deviation yet. */
const DRAFT = "stash:";
/** Starts the id of a tier post, which the API never gave us an id for. */
const WEB = "web:";

type Token = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
};
type Folder = {
  folderid: string;
  parent?: string | null;
  name: string;
  premium_folder_data?: unknown;
  subfolders?: Folder[];
};
type Tier = {
  deviationid: string;
  title?: string;
  tier?: { state?: string; dollar_price?: string };
};
type Stats = { views?: number; favourites?: number; comments?: number };

/** fetchJson that also throws on an error sent with HTTP 200. */
async function call<T>(target: string, opts: FetchOptions = {}): Promise<T> {
  // Reason: older DeviantArt docs say large uploads can fail this way.
  const res = await fetchJson<
    T & { status?: string; error_description?: string }
  >(target, opts);
  if (res.status === "error") {
    const reason = res.error_description ?? "request failed";
    throw new NetworkError(`DeviantArt: ${reason}`);
  }
  return res;
}

async function token(
  workspaceId: string,
  form: Record<string, string>,
): Promise<TokenSet> {
  const { clientId, clientSecret } = await appCreds(workspaceId, "deviantart");
  const t = await call<Token>(`${OAUTH}/token`, {
    method: "POST",
    form: { ...form, client_id: clientId, client_secret: clientSecret },
  });
  // undefined keeps the old refresh token if DeviantArt didn't rotate it.
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiresAt: secondsFromNow(t.expires_in),
  };
}

/** Every gallery folder of an account, or of `username`, with subfolders. */
async function loadFolders(
  bearer: string,
  username?: string,
): Promise<Folder[]> {
  const byId = new Map<string, Folder>();
  const add = (folder: Folder) => {
    byId.set(folder.folderid, folder);
    folder.subfolders?.forEach(add);
  };
  let offset: number | null | undefined = 0;
  while (typeof offset === "number") {
    const page: {
      results: Folder[];
      has_more?: boolean;
      next_offset?: number | null;
    } = await call(
      url(`${API}/gallery/folders`, { username, limit: 50, offset }),
      { bearer },
    );
    page.results.forEach(add);
    offset = page.has_more ? page.next_offset : null;
  }
  return [...byId.values()];
}

/** Folders anyone can see, as composer choices. */
async function folderChoices(bearer: string) {
  const folders = await loadFolders(bearer);
  const byId = new Map(folders.map((f) => [f.folderid, f]));
  const parentOf = (f: Folder) => (f.parent ? byId.get(f.parent) : undefined);
  const isPremium = (f: Folder | undefined): boolean =>
    Boolean(f && (f.premium_folder_data || isPremium(parentOf(f))));
  // Reason: the docs don't say that publishing into a premium folder keeps
  // the art locked, so those folders aren't offered.
  return folders
    .filter((f) => !isPremium(f))
    .map((f) => {
      const parent = parentOf(f);
      return {
        value: f.folderid,
        label: parent ? `${parent.name} / ${f.name}` : f.name,
      };
    });
}

async function tierChoices(bearer: string, username: string) {
  const { results } = await call<{ results: Tier[] }>(
    `${API}/user/tiers/${encodeURIComponent(username)}`,
    { bearer },
  );
  return results
    .filter(({ tier }) => !tier?.state || tier.state === "active")
    .map(({ deviationid, title = "Tier", tier }) => {
      const price = tier?.dollar_price?.replace(/^\$/, "");
      return {
        value: deviationid,
        label: price ? `${title} ($${price})` : title,
      };
    });
}

/** [group id, folder id] for each "Group / Folder" line. */
async function resolveGroups(
  bearer: string,
  raw?: string,
): Promise<[string, string][]> {
  const wanted = deviantArtGroups(raw);
  if (!wanted.length) return [];
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const { results } = await call<{
    results: { userid: string; username: string }[];
  }>(`${API}/user/whois`, {
    method: "POST",
    bearer,
    body: new URLSearchParams(
      [...new Set(wanted.map(([name]) => name))].map((name) => [
        "usernames[]",
        name,
      ]),
    ),
  });
  const ids: [string, string][] = [];
  for (const [name, folderName] of wanted) {
    const group = results.find((u) => same(u.username, name));
    if (!group) throw new NetworkError(`DeviantArt: no group called "${name}"`);
    const folder = (await loadFolders(bearer, name)).find((f) =>
      same(f.name, folderName),
    );
    if (!folder) {
      throw new NetworkError(
        `DeviantArt: ${name} has no folder called "${folderName}"`,
      );
    }
    ids.push([group.userid, folder.folderid]);
  }
  return ids;
}

// Reason: the docs don't name these numbers. They match the "Deviation
// details" labels on DeviantArt's submit page.
const SUBJECT_TYPES = { character: "4", object: "3", model: "1", artist: "5" };

/** [commercial use, changes allowed] of each Creative Commons license. */
const LICENSES: Record<string, [commercial: string, modify: string]> = {
  by: ["true", "yes"],
  "by-sa": ["true", "share"],
  "by-nd": ["true", "no"],
  "by-nc": ["false", "yes"],
  "by-nc-sa": ["false", "share"],
  "by-nc-nd": ["false", "no"],
};

/** The publish call's fields. Anything not set is left to DeviantArt. */
function publishForm(
  itemid: number,
  o: Record<string, string>,
  groups: [string, string][],
): URLSearchParams {
  const form = new URLSearchParams();
  const add = (key: string, value?: string) => {
    if (value?.trim()) form.append(key, value.trim());
  };
  const mature = o.mature || "none";
  add("itemid", String(itemid));
  add("is_mature", String(mature !== "none"));
  if (mature !== "none") add("mature_level", mature);
  for (const reason of listOf(o.matureReasons)) {
    add("mature_classification[]", reason);
  }
  if (o.aiGenerated === "true") add("is_ai_generated", "true");
  if (o.noAi === "true") add("noai", "true");
  for (const [key, type] of Object.entries(SUBJECT_TYPES)) {
    for (const name of listOf(o[key])) {
      add("subject_tags[]", name);
      add("subject_tag_types[]", type);
    }
  }
  add("location_tag", o.location);
  for (const id of listOf(o.galleries)) add("galleryids[]", id);
  add("feature", o.feature);
  for (const [group, folder] of groups) {
    add("groups[]", group);
    add("group_folders[]", folder);
  }
  const watermark = o.watermark === "true";
  // Reason: a watermark is refused unless the size is sent too.
  if (watermark || (o.size && o.size !== "0")) {
    add("display_resolution", o.size || "0");
  }
  if (watermark) add("add_watermark", "true");
  add("allow_comments", o.allowComments);
  if (o.allowDownload === "true") add("allow_free_download", "true");
  const license = LICENSES[o.license];
  if (license) {
    add("license_options[creative_commons]", "true");
    add("license_options[commercial]", license[0]);
    add("license_options[modify]", license[1]);
  }
  // The account owner chose this; docs/deviantart.md explains it.
  add("agree_submission", "1");
  add("agree_tos", "1");
  return form;
}

/** What the browser helper can't set, as the composer words it. */
function unsupportedByHelper(o: Record<string, string>): string[] {
  const checks: [string, boolean][] = [
    ["deviation details", ["character", "object", "model", "artist", "location"].some((k) => o[k]?.trim())],
    ["gallery folders", listOf(o.galleries).length > 0],
    ["Featured", o.feature === "false"],
    ["groups", Boolean(o.groups?.trim())],
    ["display size", Boolean(o.size && o.size !== "0")],
    ["watermark", o.watermark === "true"],
    ["comments", o.allowComments === "false"],
    ["free download", o.allowDownload === "true"],
    ["license", Boolean(o.license && o.license !== "none")],
  ];
  return checks.filter(([, set]) => set).map(([label]) => label);
}

type HelperResult =
  | { ok: true; url: string }
  | { ok: false; reason: string; submitted: boolean; screenshot?: string };

/**
 * Have the sandboxed browser (browser/server.ts) limit a Sta.sh draft to its
 * tiers and submit it. Never retried by itself, since it may have gone out.
 * ponytail: Retry uploads a second draft. Reuse the first if that gets old.
 */
async function postToTiers(
  acct: Account,
  helper: string,
  job: { itemid: number; title: string; tiers: string[] },
  o: Record<string, string>,
): Promise<PublishResult> {
  const cookies = JSON.parse(
    await decryptFor(
      acct.workspaceId,
      tokenAad("deviantart", acct.providerAccountId, "web-session"),
      String(acct.meta.webSessionEnc),
    ),
  );
  const result = await fetchJson<HelperResult>(`${helper}/tier-post`, {
    method: "POST",
    json: {
      ...job,
      cookies,
      mature: o.mature || "none",
      reasons: listOf(o.matureReasons),
    },
    // Five posts can be waiting, at 90 seconds each.
    timeoutMs: 8 * 60_000,
  }).catch((err: Error): HelperResult => ({
    ok: false,
    reason: `the browser helper didn't answer (${err.message})`,
    submitted: true,
  }));
  if (result.ok) return { id: `${WEB}${result.url}`, url: result.url };

  let shot = "";
  if (result.screenshot) {
    const saved = await saveUpload({
      workspaceId: acct.workspaceId,
      body: new Blob([Buffer.from(result.screenshot, "base64")]).stream(),
      originalName: "deviantart-tier-post.jpg",
      altText: "DeviantArt's page when the tier post stopped",
    }).catch(() => null);
    // Reason: no link. This text goes to the notification webhook, and /media
    // links open without signing in.
    if (saved) shot = " A screenshot is in the media library.";
  }
  throw new NetworkError(
    result.submitted
      ? `DeviantArt: the tier post may have gone out: ${result.reason}. ` +
          `Check DeviantArt before you retry.${shot}`
      : `DeviantArt: saved as a private Sta.sh draft, but ${result.reason}. ` +
          `Finish it on DeviantArt, or fix that and retry.${shot}`,
  );
}

export const deviantart: Network = {
  id: "deviantart",
  info: NETWORKS.deviantart,
  connect: {
    kind: "oauth",
    async authorize(ctx) {
      return {
        url: url(`${OAUTH}/authorize`, {
          response_type: "code",
          client_id: (await appCreds(ctx.workspaceId, "deviantart"))
            .clientId,
          redirect_uri: ctx.redirectUri,
          scope: SCOPES,
          state: ctx.state,
          code_challenge: pkceChallenge(ctx.codeVerifier),
          code_challenge_method: "S256",
        }),
      };
    },
    async exchange(ctx) {
      const t = await token(ctx.workspaceId, {
        grant_type: "authorization_code",
        code: ctx.code,
        redirect_uri: ctx.redirectUri,
        code_verifier: ctx.codeVerifier,
      });
      const me = await call<{
        userid: string;
        username: string;
        usericon: string;
      }>(`${API}/user/whoami`, { bearer: t.accessToken });
      return [
        {
          providerAccountId: me.userid,
          name: me.username,
          username: me.username,
          avatarUrl: me.usericon,
          ...t,
          // Reason: these only fill pickers, so they can't block connecting.
          meta: {
            galleries: await folderChoices(t.accessToken).catch(() => []),
            tiers: await tierChoices(t.accessToken, me.username).catch(
              () => [],
            ),
          },
        },
      ];
    },
  },

  async refresh(acct) {
    return token(acct.workspaceId, {
      grant_type: "refresh_token",
      refresh_token: acct.refreshToken ?? "",
    });
  },

  async refreshMeta(acct) {
    return {
      galleries: await folderChoices(acct.accessToken),
      // Reason: an account that sells no tiers may get an error here.
      tiers: await tierChoices(
        acct.accessToken,
        acct.username ?? acct.name,
      ).catch(() => []),
    };
  },

  async publish(acct, part, ctx) {
    const o = ctx.options;
    const image = part.media.find((m) => m.kind === "image");
    const title = o.title?.trim();
    if (!image) throw new NetworkError("DeviantArt needs an image");
    if (!title) throw new NetworkError("DeviantArt needs a title");
    // Reason: a mistyped audience must fail here, not go out to everyone.
    const [problem] = [
      ...optionErrors("deviantart", o),
      ...deviantArtErrors(o, acct.meta),
    ];
    if (problem) throw new NetworkError(problem);
    const subscribersOnly = o.audience === "subscribers";
    // Reason: before the upload, so a typo leaves nothing behind in Sta.sh.
    const groups = subscribersOnly
      ? []
      : await resolveGroups(acct.accessToken, o.groups);

    const upload = new FormData();
    upload.append("title", title);
    // Reason: DeviantArt saves a blank line as an empty text node, and then its
    // editor opens the post with "Invalid Input". A no-break space looks the
    // same and opens fine.
    upload.append(
      "artist_comments",
      part.text.trim().replace(/\n[^\S\n]*(?=\n)/g, "\n\u00a0"),
    );
    for (const tag of deviantArtTags(o.tags)) upload.append("tags[]", tag);
    if (o.originalUrl?.trim()) {
      upload.append("original_url", o.originalUrl.trim());
    }
    if (o.aiGenerated === "true") upload.append("is_ai_generated", "true");
    if (o.noAi === "true") upload.append("noai", "true");
    upload.append(
      "file",
      await openAsBlob(image.path, { type: image.mime }),
      path.basename(image.path),
    );
    const { itemid } = await call<{ itemid: number }>(`${API}/stash/submit`, {
      method: "POST",
      bearer: acct.accessToken,
      body: upload,
      timeoutMs: 5 * 60_000,
    });

    if (subscribersOnly) {
      // Reason: the API has no way to post to a tier, and publishing would
      // make the art public. The browser helper finishes it, or the owner.
      const labels = metaLabels(acct.meta, "tiers");
      const tiers = listOf(o.tiers).map((id) => labels.get(id) ?? id);
      const helper = process.env.BROWSER_URL;
      const byHand = unsupportedByHelper(o);
      const canHelp = Boolean(helper && acct.meta.webSessionEnc);
      if (helper && canHelp && !byHand.length) {
        // The tier's own title, without the price tierChoices added.
        const titles = tiers.map((t) => t.replace(/ \(\$[^()]*\)$/, ""));
        return postToTiers(acct, helper, { itemid, title, tiers: titles }, o);
      }
      return {
        id: `${DRAFT}${itemid}`,
        url: "https://www.deviantart.com/studio",
        note:
          "Not public yet: saved as a Sta.sh draft. Open it on DeviantArt, " +
          `choose "Your subscribers", pick ${tiers.join(", ")}, set the ` +
          "mature, gallery and display options, then submit." +
          (canHelp ? ` Posty can't set these for tier posts: ${byHand.join(", ")}.` : ""),
      };
    }

    // Reason: a 429 here retries the whole publish. That can leave an unused
    // Sta.sh item, but never a second deviation.
    const deviation = await call<{ deviationid: string; url: string }>(
      `${API}/stash/publish`,
      {
        method: "POST",
        bearer: acct.accessToken,
        final: true,
        body: publishForm(itemid, o, groups),
      },
    );
    return { id: deviation.deviationid, url: deviation.url };
  },

  async metrics(acct, id) {
    // ponytail: no stats for tier posts. Look up their deviation id for them.
    if (id.startsWith(DRAFT) || id.startsWith(WEB)) return {};
    const res = await call<{ metadata: { stats?: Stats }[] }>(
      url(`${API}/deviation/metadata`, {
        "deviationids[]": id,
        ext_stats: "true",
      }),
      { bearer: acct.accessToken },
    );
    const stats = res.metadata[0]?.stats;
    return {
      views: stats?.views ?? null,
      likes: stats?.favourites ?? null,
      comments: stats?.comments ?? null,
    };
  },
};
