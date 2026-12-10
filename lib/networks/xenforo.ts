// XenForo 2 forums have no API for members, so this does what a browser
// does: log in with a form, then post the reply or new-thread form with the
// page's CSRF token, all over plain HTTP.
import { fitImage, MIME_EXT, type MediaItem } from "@/lib/media";
import { decryptFor, encryptFor, tokenAad } from "@/lib/vault";
import { NETWORKS, xenforoTarget } from "./catalog";
import { NetworkError } from "./http";
import type { Account, Network } from "./types";

const UA = "Mozilla/5.0 (compatible; Posty/1.0)";
// ponytail: XenForo's usual 1 MB attachment cap. Make it per-forum if one
// allows more and image quality matters.
const MAX_IMAGE_BYTES = 1_000_000;
const FLOOD_RE = /wait at least \d+ seconds?/i;

/** One visit to a forum: its base URL and the cookies collected so far. */
type Session = { base: string; prefix: string; jar: Map<string, string> };

type Page = { html: string; csrf: string; loggedIn: boolean; cookiePrefix: string };

type Reply = {
  status?: string;
  errors?: string[] | Record<string, string>;
  redirect?: string;
  message?: string;
  attachment?: { attachment_id?: number };
};

const decode = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const match = (html: string, re: RegExp) => {
  const m = html.match(re);
  return m ? decode(m[1]) : null;
};
const hostOf = (url: string) => new URL(url).host;

/** https origin plus any sub-path (forums can live at /community), no trailing slash. */
export function normalizeForum(input: string): string {
  const raw = input.trim();
  const u = new URL(raw.includes("://") ? raw : `https://${raw}`);
  if (u.protocol !== "https:") throw new NetworkError("The forum URL must use https");
  return u.origin + u.pathname.replace(/\/(index\.php)?$/, "").replace(/\/$/, "");
}

/**
 * Start a visit. Reason: forums cache guest pages (Cloudflare, LiteSpeed)
 * unless a session cookie is sent, and a cached page's CSRF token matches no
 * cookie of ours, so an empty one goes out until the forum sets a real one.
 */
function session(base: string, prefix: string, cookie?: string): Session {
  const jar = new Map([[`${prefix}session`, ""]]);
  if (cookie) {
    const i = cookie.indexOf("=");
    jar.set(cookie.slice(0, i), cookie.slice(i + 1));
  }
  return { base, prefix, jar };
}

function keepCookies(jar: Map<string, string>, res: Response) {
  for (const line of res.headers.getSetCookie()) {
    const [pair, ...attrs] = line.split(";");
    const i = pair.indexOf("=");
    const name = pair.slice(0, i).trim();
    const gone = /max-age=0|expires=thu, 01 jan 1970/i.test(attrs.join(";"));
    if (gone) jar.delete(name);
    else jar.set(name, pair.slice(i + 1).trim());
  }
}

/**
 * fetch with the session's cookies. GET redirects are followed only within
 * the forum's origin, so its cookies never go to another site.
 */
async function send(s: Session, url: string, init: RequestInit = {}): Promise<Response> {
  for (let hop = 0; hop < 5; hop++) {
    const cookie = [...s.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        redirect: "manual",
        headers: { "User-Agent": UA, Cookie: cookie },
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      // Reason: a timeout is ambiguous (the post may exist), so it's never retried.
      throw new NetworkError(`Request to ${hostOf(url)} failed: ${(err as Error).message}`);
    }
    keepCookies(s.jar, res);
    if (res.headers.get("cf-mitigated") === "challenge") {
      throw new NetworkError(`${hostOf(url)} shows a Cloudflare bot check, so Posty can't post there`);
    }
    const next = res.headers.get("location");
    const nextUrl = next && new URL(next, url);
    if (init.method === "POST" || res.status < 300 || res.status >= 400 || !nextUrl) return res;
    if (nextUrl.origin !== new URL(s.base).origin) return res;
    url = nextUrl.toString();
  }
  throw new NetworkError(`Too many redirects from ${hostOf(s.base)}`);
}

function readPage(html: string): Page {
  const tag = html.match(/<html[^>]*>/)?.[0] ?? "";
  return {
    html,
    csrf: match(tag, /data-csrf="([^"]*)"/) ?? "",
    loggedIn: /data-logged-in="true"/.test(tag),
    cookiePrefix: match(tag, /data-cookie-prefix="([^"]*)"/) ?? "xf_",
  };
}

async function getPage(s: Session, route: string): Promise<Page> {
  const res = await send(s, `${s.base}/index.php?${route}`);
  const html = await res.text();
  if (!res.ok) {
    throw new NetworkError(`${hostOf(s.base)} ${res.status} on ${route}`, res.status, res.status === 429 || res.status >= 500);
  }
  return readPage(html);
}

/**
 * POST a form and read XenForo's JSON reply. `final` marks the post itself:
 * a 5xx there might still have posted, so only flood control is retried.
 */
async function postForm(s: Session, url: string, body: URLSearchParams | FormData, final = false): Promise<Reply> {
  body.set("_xfResponseType", "json");
  const res = await send(s, url, { method: "POST", body });
  const location = res.headers.get("location");
  // Some forums answer a successful form with a plain redirect instead of JSON;
  // a redirect to the login page means the form was refused.
  if (res.status >= 300 && res.status < 400 && location) {
    if (/[?/]login(\/|$)/.test(location)) throw new NetworkError(`${hostOf(url)} sent the form back to its login page`, res.status);
    return { status: "ok", redirect: new URL(location, url).toString() };
  }
  const text = await res.text();
  const transient = !final && (res.status === 429 || res.status >= 500);
  let reply: Reply;
  try {
    reply = JSON.parse(text) as Reply;
  } catch {
    throw new NetworkError(`${hostOf(url)} ${res.status}: ${text.slice(0, 200)}`, res.status, transient);
  }
  if (reply.status !== "error" && !reply.errors && res.ok) return reply;
  const msg = Object.values(reply.errors ?? {}).join(" ") || `HTTP ${res.status}`;
  // Reason: flood control refuses before anything is posted, so a retry is safe.
  // ponytail: matches English wording only; add other forum languages if needed.
  throw new NetworkError(`${hostOf(url)}: ${msg}`, res.status, transient || FLOOD_RE.test(msg));
}

/** Log in and return the "stay logged in" cookie, e.g. `xf_user=12,abc`. */
async function login(s: Session, identifier: string, password: string): Promise<string> {
  const page = await getPage(s, "login/");
  const reply = await postForm(
    s,
    `${s.base}/index.php?login/login`,
    new URLSearchParams({ login: identifier, password, remember: "1", _xfToken: page.csrf, _xfRedirect: `${s.base}/` }),
  );
  if (reply.redirect?.includes("two-step")) {
    throw new NetworkError("This forum account has two-step login on, which Posty can't complete");
  }
  const name = `${s.prefix}user`;
  const value = s.jar.get(name);
  if (!value || !userIdOf(value)) throw new NetworkError(`Logging in to ${hostOf(s.base)} failed`);
  return `${name}=${value}`;
}

/** The user id in a "stay logged in" cookie value: `12,key`, sent by PHP as `12%2Ckey`. */
const userIdOf = (value: string) => decodeURIComponent(value).match(/^(\d+),/)?.[1] ?? null;

async function relogin(acct: Account, s: Session) {
  const password = await decryptFor(
    acct.workspaceId,
    tokenAad("xenforo", acct.providerAccountId, "app-password"),
    String(acct.meta.appPasswordEnc),
  );
  try {
    await login(s, String(acct.meta.login), password);
  } catch (err) {
    throw new NetworkError(`Logging in again failed: ${(err as Error).message}`, null, false, true);
  }
}

/** Upload images through the page's attachment form; returns BB code to append. */
async function attach(s: Session, page: Page, media: MediaItem[]): Promise<{ bbCode: string; fields: Record<string, string> }> {
  const href = match(page.html, /data-upload-href="([^"]*)"/);
  const hash = match(page.html, /name="attachment_hash"\s+value="([^"]*)"/);
  const combined = match(page.html, /name="attachment_hash_combined"\s+value="([^"]*)"/);
  if (!href || !hash) throw new NetworkError("This forum doesn't let your account attach files here");
  const uploadUrl = new URL(href, `${s.base}/`);
  if (uploadUrl.origin !== new URL(s.base).origin) throw new NetworkError("The forum's upload URL is on another site");
  const tags: string[] = [];
  for (const item of media) {
    const blob = await fitImage(item, MAX_IMAGE_BYTES);
    if (!blob) throw new NetworkError("Image is too large for the forum even after compression");
    const form = new FormData();
    form.set("upload", blob, `${item.mediaId}.${MIME_EXT[blob.type]}`);
    form.set("_xfToken", page.csrf);
    const reply = await postForm(s, uploadUrl.toString(), form);
    const id = reply.attachment?.attachment_id;
    if (!id) throw new NetworkError(`${hostOf(s.base)} didn't return the uploaded attachment`);
    // Reason: quotes and brackets would end the BB code attribute early.
    const alt = item.altText.replace(/["[\]\s]+/g, " ").trim();
    tags.push(`[ATTACH type="full"${alt ? ` alt="${alt}"` : ""}]${id}[/ATTACH]`);
  }
  return {
    bbCode: tags.join("\n"),
    fields: { attachment_hash: hash, ...(combined ? { attachment_hash_combined: combined } : {}) },
  };
}

export const xenforo: Network = {
  id: "xenforo",
  info: NETWORKS.xenforo,
  connect: {
    kind: "form",
    fields: [
      { name: "forumUrl", label: "Forum URL", type: "url", placeholder: "https://forum.example.com" },
      { name: "login", label: "Username or email", type: "text" },
      { name: "password", label: "Password", type: "password", help: "Kept encrypted, to log in again when the forum ends the session." },
    ],
    async verify(input, workspaceId) {
      const entered = normalizeForum(input.forumUrl ?? "");
      // Take the forum's canonical host (www or not) before sending any cookie.
      const probe = await fetch(`${entered}/index.php?login/`, {
        headers: { "User-Agent": UA },
        signal: AbortSignal.timeout(60_000),
      }).catch((err: Error) => {
        throw new NetworkError(`Couldn't reach ${hostOf(entered)}: ${err.message}`);
      });
      const landed = new URL(probe.url);
      if (landed.protocol !== "https:") throw new NetworkError("The forum URL must use https");
      const subPath = entered.slice(new URL(entered).origin.length); // "" or "/community"
      const base = landed.origin + subPath;
      const first = readPage(await probe.text());
      if (!first.csrf) throw new NetworkError(`${hostOf(base)} doesn't look like a XenForo 2 forum`);

      const identifier = (input.login ?? "").trim();
      const password = input.password;
      const cookie = await login(session(base, first.cookiePrefix), identifier, password);
      const userId = userIdOf(cookie.slice(cookie.indexOf("=") + 1));
      const where = landed.host + subPath;
      const providerAccountId = `${userId}@${where}`;
      return [
        {
          providerAccountId,
          name: `${identifier} (${where})`,
          username: `${identifier}@${where}`,
          accessToken: cookie,
          meta: {
            forumUrl: base,
            login: identifier,
            appPasswordEnc: await encryptFor(workspaceId, tokenAad("xenforo", providerAccountId, "app-password"), password),
          },
        },
      ];
    },
  },

  async publish(acct, part, ctx) {
    const target = xenforoTarget(ctx.options.target ?? "");
    if (!target) throw new NetworkError("Post to must be a XenForo thread or forum URL");
    const prefix = acct.accessToken.slice(0, acct.accessToken.indexOf("=")).replace(/user$/, "");
    const s = session(String(acct.meta.forumUrl), prefix, acct.accessToken);
    const formRoute = target.kind === "thread" ? `threads/${target.id}/` : `forums/${target.id}/post-thread`;

    let page = await getPage(s, formRoute);
    if (!page.loggedIn) {
      // ponytail: the new cookie isn't saved, so every post logs in again
      // until the account is reconnected. Add refresh() if a forum minds.
      ctx.log("forum session ended; logging in again");
      await relogin(acct, s);
      page = await getPage(s, formRoute);
      if (!page.loggedIn) throw new NetworkError("The forum still shows you as logged out", null, false, true);
    }

    const files = part.media.length ? await attach(s, page, part.media) : null;
    const body = new URLSearchParams({
      _xfToken: page.csrf,
      message: [part.text.trim(), files?.bbCode].filter(Boolean).join("\n\n"),
      ...(target.kind === "forum" ? { title: ctx.options.title?.trim() ?? "" } : {}),
      ...files?.fields,
    });
    const action = target.kind === "thread" ? `threads/${target.id}/add-reply` : `forums/${target.id}/post-thread`;
    const reply = await postForm(s, `${s.base}/index.php?${action}`, body, true);
    if (reply.message) ctx.log(reply.message); // e.g. "awaiting moderator approval"
    // Reason: it's posted either way, so fall back to the page rather than fail.
    const url = reply.redirect ?? `${s.base}/index.php?${formRoute}`;
    return { id: url, url };
  },
};
