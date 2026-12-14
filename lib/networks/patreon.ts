// Patreon API v2. It can read a creator's pages and tiers but can't create a
// post, so Posty reminds you when one is due and you finish it on Patreon.
import { appCreds } from "@/lib/vault";
import { NETWORKS } from "./catalog";
import {
  fetchJson,
  type FetchOptions,
  NetworkError,
  secondsFromNow,
  url,
} from "./http";
import type { Network, TokenSet } from "./types";

const SITE = "https://www.patreon.com";
// Reason: Patreon may answer 403 to calls that don't name the app.
const HEADERS = { "User-Agent": "Posty" };

type Token = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
};

type Campaign = {
  id: string;
  attributes: {
    name?: string | null;
    vanity?: string | null;
    image_small_url?: string | null;
  };
  relationships?: { tiers?: { data?: { id: string }[] } };
};

type Included = {
  type: string;
  id: string;
  attributes?: { title?: string; amount_cents?: number; published?: boolean };
};

async function token(
  workspaceId: string,
  form: Record<string, string>,
): Promise<TokenSet> {
  const { clientId, clientSecret } = await appCreds(workspaceId, "patreon");
  const t = await fetchJson<Token>(`${SITE}/api/oauth2/token`, {
    method: "POST",
    headers: HEADERS,
    form: { ...form, client_id: clientId, client_secret: clientSecret },
  }).catch((err) => {
    if (err instanceof NetworkError && err.message.includes("invalid_grant")) {
      err.reconnect = true;
    }
    throw err;
  });
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiresAt: secondsFromNow(t.expires_in),
  };
}

/** The creator's pages, each with its published tiers as composer choices. */
async function pages(bearer: string) {
  const opts: FetchOptions = { bearer, headers: HEADERS };
  const res = await fetchJson<{ data: Campaign[]; included?: Included[] }>(
    url(`${SITE}/api/oauth2/v2/campaigns`, {
      include: "tiers",
      "fields[campaign]": "name,vanity,image_small_url",
      "fields[tier]": "title,amount_cents,published",
    }),
    opts,
  );
  return res.data.map((page) => {
    const ids = new Set(page.relationships?.tiers?.data?.map((t) => t.id));
    const tiers = (res.included ?? [])
      .filter((i) => i.type === "tier" && ids.has(i.id))
      .filter((t) => t.attributes?.published)
      .map((t) => ({
        value: t.id,
        title: t.attributes?.title || "Untitled tier",
        cents: t.attributes?.amount_cents ?? 0,
      }))
      .sort((a, b) => a.cents - b.cents)
      .map(({ value, title, cents }) => ({
        value,
        label: `${title} ($${(cents / 100).toFixed(2)})`,
      }));
    return { id: page.id, ...page.attributes, tiers };
  });
}

export const patreon: Network = {
  id: "patreon",
  info: NETWORKS.patreon,
  connect: {
    kind: "oauth",
    async authorize(ctx) {
      return {
        url: url(`${SITE}/oauth2/authorize`, {
          response_type: "code",
          client_id: (await appCreds(ctx.workspaceId, "patreon")).clientId,
          redirect_uri: ctx.redirectUri,
          scope: "campaigns",
          state: ctx.state,
        }),
      };
    },
    async exchange(ctx) {
      const t = await token(ctx.workspaceId, {
        grant_type: "authorization_code",
        code: ctx.code,
        redirect_uri: ctx.redirectUri,
      });
      const found = await pages(t.accessToken);
      if (!found.length) {
        throw new NetworkError(
          "This Patreon login has no creator page. Create one on Patreon first.",
        );
      }
      return found.map((page) => ({
        providerAccountId: page.id,
        name: page.name || page.vanity || "Patreon page",
        username: page.vanity,
        avatarUrl: page.image_small_url,
        ...t,
        meta: { tiers: page.tiers },
      }));
    },
  },

  // Patreon calls both tokens single-use: always hand back the new one.
  async refresh(acct) {
    return token(acct.workspaceId, {
      grant_type: "refresh_token",
      refresh_token: acct.refreshToken ?? "",
    });
  },

  async refreshMeta(acct) {
    const found = await pages(acct.accessToken);
    const page = found.find((p) => p.id === acct.providerAccountId);
    if (!page) throw new NetworkError("This page is no longer on that Patreon login");
    return { tiers: page.tiers };
  },

  // The worker never calls this: `byHand` networks stop at a reminder.
  async publish() {
    throw new NetworkError("Patreon posts are finished by hand");
  },
};
