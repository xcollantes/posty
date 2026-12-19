/**
 * Google Business Profile posts ("Updates"). Google has to approve the
 * project first: docs/google-business.md.
 * Docs: https://developers.google.com/my-business/content/posts-data
 */
import { fetchUrl } from "@/lib/gcs";
import { asJpeg } from "@/lib/media";
import { NETWORKS } from "./catalog";
import { googleAuthorize, googleExchange, googleRefresh } from "./google";
import { fetchJson, NetworkError, url } from "./http";
import type { Network } from "./types";

const SCOPE = "https://www.googleapis.com/auth/business.manage";
const MAX_PHOTO_BYTES = 5_000_000;

type Location = {
  name: string; // locations/{id}
  title: string;
  languageCode?: string;
  storeCode?: string;
  storefrontAddress?: { addressLines?: string[]; locality?: string };
};
type LocalPost = { name: string; state?: string; searchUrl?: string };

/** Every page of a Google list, whose items are under `key`. */
async function listAll<T>(base: string, key: string, params: Record<string, string | number>, bearer: string): Promise<T[]> {
  const items: T[] = [];
  let pageToken: string | undefined;
  do {
    const page = await fetchJson<Record<string, unknown>>(url(base, { ...params, pageToken }), { bearer }).catch((err) => {
      if (err instanceof NetworkError && (err.status === 403 || err.status === 429)) {
        throw new NetworkError(
          `Google refused. Check that it has approved your project and that its Business Profile APIs are on (docs/google-business.md). ${err.message}`,
          err.status,
        );
      }
      throw err;
    });
    items.push(...((page[key] as T[] | undefined) ?? []));
    pageToken = page.nextPageToken as string | undefined;
  } while (pageToken);
  return items;
}

export const googlebusiness: Network = {
  id: "googlebusiness",
  info: NETWORKS.googlebusiness,
  connect: {
    kind: "oauth",
    authorize: (ctx) => googleAuthorize("googlebusiness", SCOPE, ctx),
    async exchange(ctx) {
      const tokens = await googleExchange("googlebusiness", ctx);
      const accounts = await listAll<{ name: string }>(
        "https://mybusinessaccountmanagement.googleapis.com/v1/accounts",
        "accounts",
        { pageSize: 20 },
        tokens.accessToken,
      );
      // A location can be in several accounts, such as a group and its owner's.
      const found = new Map<string, { account: string; location: Location }>();
      for (const { name: account } of accounts) {
        const locations = await listAll<Location>(
          `https://mybusinessbusinessinformation.googleapis.com/v1/${account}/locations`,
          "locations",
          { pageSize: 100, readMask: "name,title,languageCode,storeCode,storefrontAddress" },
          tokens.accessToken,
        );
        for (const location of locations) if (!found.has(location.name)) found.set(location.name, { account, location });
      }
      if (!found.size) throw new NetworkError("This Google account doesn't manage any business locations");
      return [...found.values()].map(({ account, location: l }) => ({
        ...tokens,
        providerAccountId: l.name.replace("locations/", ""),
        name: l.title,
        // Tells apart the branches of a chain, which share a title.
        username: [l.storefrontAddress?.addressLines?.[0], l.storefrontAddress?.locality].filter(Boolean).join(", ") || l.storeCode || null,
        meta: { parent: `${account}/${l.name}`, languageCode: l.languageCode },
      }));
    },
  },
  refresh: (acct) => googleRefresh("googlebusiness", acct),

  async publish(acct, part, { options }) {
    const button = options.button && options.button !== "none" ? options.button : null;
    const [photo] = part.media;
    const post = await fetchJson<LocalPost>(`https://mybusiness.googleapis.com/v4/${acct.meta.parent}/localPosts`, {
      method: "POST",
      bearer: acct.accessToken,
      final: true,
      json: {
        topicType: "STANDARD",
        languageCode: acct.meta.languageCode,
        summary: part.text,
        // Call uses the profile's phone number, and Google wants no link with it.
        callToAction: button ? { actionType: button, url: button === "CALL" ? undefined : options.buttonUrl?.trim() } : undefined,
        media: photo
          ? [{ mediaFormat: "PHOTO", sourceUrl: await fetchUrl(acct.workspaceId, await asJpeg(photo, MAX_PHOTO_BYTES)) }]
          : undefined,
      },
    });
    if (post.state === "REJECTED") throw new NetworkError("Google rejected this post for breaking its content policy");
    return {
      id: post.name,
      url: post.searchUrl ?? "",
      note: post.state === "PROCESSING" ? "Google was still checking this post. Look at your profile to see if it's live." : undefined,
    };
  },
  // No metrics: Google turned off post insights on 2023-02-20.
};
