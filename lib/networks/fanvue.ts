// Fanvue API v1. Files go up in signed parts, and a post is created only
// once Fanvue has finished processing all of them.
import { openAsBlob } from "node:fs";
import path from "node:path";
import { pkceChallenge } from "@/lib/crypto";
import type { MediaItem } from "@/lib/media";
import { appCreds } from "@/lib/vault";
import { NETWORKS } from "./catalog";
import {
  fanvueAnswers,
  fanvueCents,
  fanvueErrors,
  hasFanvuePoll,
  listOf,
} from "./options";
import {
  basicAuth,
  fetchJson,
  type FetchOptions,
  NetworkError,
  pollUntil,
  request,
  secondsFromNow,
  url,
} from "./http";
import type { Network, TokenSet } from "./types";

const OAUTH = "https://auth.fanvue.com/oauth2";
const API = "https://api.fanvue.com/v1";
const SCOPES =
  "openid offline_access offline read:self read:media write:media read:post write:post";
/** Parts signed per request: signed URLs expire, so not the whole file. */
const SIGN_BATCH = 10;
const PROCESSING_MS = 10 * 60_000;
const DAY = 86_400_000;
/** Media status poll interval; Fanvue allows 200 requests a minute. */
export const fanvuePoll = { intervalMs: 5_000 };

type Token = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
};

const api = <T>(route: string, bearer: string, opts: FetchOptions = {}) =>
  fetchJson<T>(`${API}${route}`, {
    ...opts,
    bearer,
    headers: { "X-Fanvue-API-Version": "2025-06-26" },
  });

async function token(
  workspaceId: string,
  form: Record<string, string>,
): Promise<TokenSet> {
  const { clientId, clientSecret } = await appCreds(workspaceId, "fanvue");
  const t = await fetchJson<Token>(`${OAUTH}/token`, {
    method: "POST",
    // Reason: Fanvue rejects credentials sent in the body.
    headers: { Authorization: basicAuth(clientId, clientSecret) },
    form,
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

/** Upload one file and return its media id. It still has to be processed. */
async function upload(item: MediaItem, bearer: string): Promise<string> {
  const file = await openAsBlob(item.path);
  const name = path.basename(item.path);
  const session = await api<{
    mediaUuid: string;
    uploadId: string;
    partSize: number;
  }>("/media/uploads", bearer, {
    method: "POST",
    json: {
      name,
      filename: name,
      mediaType: item.kind,
      sizeBytes: file.size,
    },
  });
  const route = `/media/uploads/${encodeURIComponent(session.uploadId)}`;
  const total = Math.ceil(file.size / session.partSize);
  const parts: { PartNumber: number; ETag: string }[] = [];
  for (let from = 1; from <= total; from += SIGN_BATCH) {
    const to = Math.min(from + SIGN_BATCH - 1, total);
    const signed = await api<{ parts: { partNumber: number; url: string }[] }>(
      `${route}/parts/urls?from=${from}&to=${to}`,
      bearer,
    );
    for (const { partNumber, url: target } of signed.parts) {
      const start = (partNumber - 1) * session.partSize;
      const res = await request(target, {
        method: "PUT",
        body: file.slice(start, start + session.partSize),
        timeoutMs: 5 * 60_000,
      });
      const etag = res.headers.get("ETag");
      if (!etag) throw new NetworkError("Fanvue upload returned no ETag");
      parts.push({ PartNumber: partNumber, ETag: etag });
    }
  }
  await api(route, bearer, { method: "PATCH", json: { parts } });
  return session.mediaUuid;
}

/** Wait until Fanvue has processed every file. */
async function waitReady(ids: string[], bearer: string) {
  // Reason: one deadline for all files, checked one by one, since Fanvue
  // processes them side by side but allows only 6 requests at once.
  const deadline = Date.now() + PROCESSING_MS;
  for (const id of ids) {
    await pollUntil(
      async () => {
        const media = await api<{ status: string; errorReason?: string }>(
          `/media/${id}`,
          bearer,
        );
        if (media.status === "error") {
          const reason = media.errorReason ?? "unknown reason";
          throw new NetworkError(`Fanvue couldn't process a file: ${reason}`);
        }
        return media.status === "ready" ? true : undefined;
      },
      {
        intervalMs: fanvuePoll.intervalMs,
        timeoutMs: deadline - Date.now(),
        what: "Fanvue processing",
      },
    );
  }
}

/** The creator's collections, as composer choices. */
async function loadCollections(bearer: string) {
  const all: { value: string; label: string }[] = [];
  let cursor: string | null | undefined;
  do {
    const page = await api<{
      data: { uuid: string; label: string }[];
      nextCursor?: string | null;
    }>(
      `/collections?size=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      bearer,
    );
    all.push(...page.data.map((c) => ({ value: c.uuid, label: c.label })));
    cursor = page.nextCursor;
  } while (cursor);
  return all;
}

/**
 * The post's poll, if it has one. Takes the files it uses out of `ids`, so
 * they aren't attached to the post as well.
 */
function pollFrom(options: Record<string, string>, ids: string[]) {
  if (!hasFanvuePoll(options)) return undefined;
  const isImage = options.pollType === "image";
  return {
    question: options.pollQuestion.trim(),
    type: isImage ? "image" : "text",
    duration:
      options.pollDuration === "open" ? null : options.pollDuration || "24h",
    heroMediaUuid: options.pollHeader === "true" ? ids.shift() : undefined,
    answers: isImage
      ? ids.splice(0).map((mediaUuid) => ({ mediaUuid }))
      : fanvueAnswers(options.pollAnswers),
  };
}

export const fanvue: Network = {
  id: "fanvue",
  info: NETWORKS.fanvue,
  connect: {
    kind: "oauth",
    async authorize(ctx) {
      return {
        url: url(`${OAUTH}/auth`, {
          response_type: "code",
          client_id: (await appCreds(ctx.workspaceId, "fanvue")).clientId,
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
      const me = await api<{
        uuid: string;
        handle: string;
        displayName?: string | null;
        avatarUrl?: string | null;
        isCreator: boolean;
      }>("/users/me", t.accessToken);
      if (!me.isCreator) {
        throw new NetworkError(
          "This Fanvue account isn't a creator account, so it can't post.",
        );
      }
      return [
        {
          providerAccountId: me.uuid,
          name: me.displayName || me.handle,
          username: me.handle,
          avatarUrl: me.avatarUrl,
          ...t,
          // Reason: collections are optional, so they can't block connecting.
          meta: {
            collections: await loadCollections(t.accessToken).catch(() => []),
          },
        },
      ];
    },
  },

  // Refresh tokens are single-use: always hand back the new one.
  async refresh(acct) {
    return token(acct.workspaceId, {
      grant_type: "refresh_token",
      refresh_token: acct.refreshToken ?? "",
    });
  },

  // Reason: Fanvue doesn't say how long an unused refresh token lasts, so
  // don't wait for the sweep's default of 30 days.
  shouldRefresh: (acct) => Date.now() - acct.tokenIssuedAt.getTime() > 7 * DAY,

  async refreshMeta(acct) {
    return { collections: await loadCollections(acct.accessToken) };
  },

  async publish(acct, part, ctx) {
    // Reason: the publisher doesn't re-validate, and a mistyped price must
    // never go out as an unlocked post.
    const [problem] = fanvueErrors(ctx.options, part.media);
    if (problem) throw new NetworkError(problem);

    const ids: string[] = [];
    for (const item of part.media) {
      ids.push(await upload(item, acct.accessToken));
    }
    await waitReady(ids, acct.accessToken);

    const teaser = ctx.options.teaser === "true" ? ids.shift() : undefined;
    const poll = pollFrom(ctx.options, ids);
    const collections = listOf(ctx.options.collections);
    const post = await api<{ uuid: string }>("/posts", acct.accessToken, {
      method: "POST",
      final: true,
      json: {
        text: part.text || undefined,
        audience: ctx.options.audience || "subscribers",
        mediaUuids: ids.length ? ids : undefined,
        mediaPreviewUuid: teaser,
        price: fanvueCents(ctx.options.price) ?? undefined,
        collectionUuids: collections.length ? collections : undefined,
        expiresAt: ctx.options.expiresAt?.trim() || undefined,
        poll,
      },
    });
    let note: string | undefined;
    if (ctx.options.pin === "true") {
      // Reason: the post is live, so an error here must not fail (and retry)
      // the whole publish.
      await api(`/posts/${post.uuid}/pin`, acct.accessToken, {
        method: "POST",
      }).catch((err: Error) => {
        note = `Published, but pinning it failed: ${err.message}`;
      });
    }
    // ponytail: Fanvue documents no post URL, so this links to the profile.
    // Swap in the real one once it's known.
    return {
      id: post.uuid,
      url: `https://www.fanvue.com/${acct.username ?? ""}`,
      ...(note ? { note } : {}),
    };
  },

  async firstComment(acct, post, text) {
    await api(`/posts/${post.id}/comments`, acct.accessToken, {
      method: "POST",
      final: true,
      json: { text },
    });
  },

  async metrics(acct, id) {
    const post = await api<{ likesCount?: number; commentsCount?: number }>(
      `/posts/${id}`,
      acct.accessToken,
    );
    return {
      likes: post.likesCount ?? null,
      comments: post.commentsCount ?? null,
    };
  },
};
