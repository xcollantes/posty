import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MediaItem } from "@/lib/media";
import { NetworkError } from "@/lib/networks/http";
import type { Account, FormConnect, PublishContext } from "@/lib/networks/types";
import { normalizeForum, xenforo } from "@/lib/networks/xenforo";

vi.mock("@/lib/vault", () => ({
  encryptFor: async (_ws: string, _aad: string, plain: string) => `enc:${plain}`,
  decryptFor: async (_ws: string, _aad: string, stored: string) => stored.replace(/^enc:/, ""),
  tokenAad: (network: string, id: string, field: string) => `token:${network}:${id}:${field}`,
}));

const FORUM = "https://forum.example.com";

type Call = { method: string; url: string; init: RequestInit };
type Route = [string, RegExp, () => Response];

/** Stub fetch: first matching [method, pattern, responder] wins; records calls. */
function stubFetch(routes: Route[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ method, url: input, init });
    const route = routes.find(([m, re]) => m === method && re.test(input));
    if (!route) throw new Error(`Unexpected fetch ${method} ${input}`);
    const res = route[2]();
    // A responder can set url itself to stand for a followed redirect.
    if (!res.url) Object.defineProperty(res, "url", { value: input });
    return res;
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const html = (body: string, { loggedIn = false, csrf = "tok1", cookies = [] as string[] } = {}) =>
  new Response(
    `<!DOCTYPE html>\n<html id="XF" lang="en-US"\n\tdata-logged-in="${loggedIn}"\n\tdata-cookie-prefix="xf_"\n\tdata-csrf="${csrf}"\n\tclass="has-no-js">\n<body>${body}</body></html>`,
    { status: 200, headers: [["Content-Type", "text/html"], ...cookies.map((c): [string, string] => ["Set-Cookie", c])] },
  );

const json = (body: unknown, status = 200, cookies: string[] = []) =>
  new Response(JSON.stringify(body), {
    status,
    headers: [["Content-Type", "application/json"], ...cookies.map((c): [string, string] => ["Set-Cookie", c])],
  });

const ATTACH_FORM =
  '<input type="hidden" name="attachment_hash" value="h123" />' +
  '<input type="hidden" name="attachment_hash_combined" value="{&quot;type&quot;:&quot;post&quot;,&quot;context&quot;:{&quot;node_id&quot;:7},&quot;hash&quot;:&quot;h123&quot;}" />' +
  '<a class="button" data-upload-href="/attachments/upload?type=post&amp;context[node_id]=7&amp;hash=h123">Attach files</a>';

const acct = (over: Partial<Account> = {}): Account => ({
  socialAccountId: "sa1",
  workspaceId: "ws",
  providerAccountId: "12@forum.example.com",
  name: "me (forum.example.com)",
  username: "me@forum.example.com",
  accessToken: "xf_user=12,abc",
  refreshToken: null,
  expiresAt: null,
  tokenIssuedAt: new Date(),
  meta: { forumUrl: FORUM, login: "me", appPasswordEnc: "enc:pw" },
  ...over,
});

const ctx = (options: Record<string, string>): PublishContext => ({ idempotencyKey: "k", options, log: () => {} });

const bodyOf = (call: Call) => new URLSearchParams(call.init.body as URLSearchParams);
const cookieOf = (call: Call) => new Headers(call.init.headers).get("Cookie") ?? "";

function image(altText = "A cat"): MediaItem {
  const dir = mkdtempSync(path.join(tmpdir(), "posty-xf-"));
  const file = path.join(dir, "cat.png");
  writeFileSync(file, Buffer.from("fake png bytes"));
  return {
    mediaId: "0b6a3c1e-1111-4222-8333-944455556666",
    kind: "image",
    mime: "image/png",
    path: file,
    url: "https://media.example.com/cat.png",
    sizeBytes: 14,
    width: 10,
    height: 10,
    durationSeconds: null,
    altText,
  };
}

const connect = xenforo.connect as FormConnect;

describe("xenforo connect", () => {
  it("normalizes the forum URL", () => {
    expect(normalizeForum("forum.example.com/")).toBe(FORUM);
    expect(normalizeForum("https://example.com/community/index.php")).toBe("https://example.com/community");
    expect(() => normalizeForum("http://forum.example.com")).toThrow(/https/);
  });

  it("logs in and keeps the stay-logged-in cookie and the encrypted password", async () => {
    const calls = stubFetch([
      ["GET", /index\.php\?login\/$/, () => html("", { cookies: ["xf_csrf=c1; path=/; secure"] })],
      ["POST", /index\.php\?login\/login$/, () => json({ status: "ok", redirect: `${FORUM}/` }, 200, ["xf_user=12%2Cabc; path=/; expires=Fri, 01 Jan 2027 00:00:00 GMT", "xf_session=s1; path=/"])],
    ]);
    // PHP url-encodes cookie values, so the comma arrives as %2C and goes back as is.
    const [account] = await connect.verify({ forumUrl: "forum.example.com", login: "me", password: "pw" }, "ws");
    expect(account).toMatchObject({
      providerAccountId: "12@forum.example.com",
      accessToken: "xf_user=12%2Cabc",
      name: "me (forum.example.com)",
      meta: { forumUrl: FORUM, login: "me", appPasswordEnc: "enc:pw" },
    });
    const post = calls.find((c) => c.method === "POST")!;
    expect(Object.fromEntries(bodyOf(post))).toMatchObject({ login: "me", password: "pw", remember: "1", _xfToken: "tok1", _xfResponseType: "json" });
    // The empty session cookie gets an uncached page whose token matches our csrf cookie.
    expect(cookieOf(calls[1])).toContain("xf_session=");
    expect(cookieOf(post)).toContain("xf_csrf=c1");
  });

  it("also reads a cookie whose comma isn't encoded", async () => {
    stubFetch([
      ["GET", /login\/$/, () => html("")],
      ["POST", /login\/login$/, () => json({ status: "ok", redirect: `${FORUM}/` }, 200, ["xf_user=12,abc; path=/"])],
    ]);
    const [account] = await connect.verify({ forumUrl: FORUM, login: "me", password: "pw" }, "ws");
    expect(account.providerAccountId).toBe("12@forum.example.com");
    expect(account.accessToken).toBe("xf_user=12,abc");
  });

  it("uses the forum's canonical host and keeps its sub-path", async () => {
    const calls = stubFetch([
      [
        "GET",
        /login\/$/,
        () => {
          const res = html("");
          Object.defineProperty(res, "url", { value: "https://www.example.com/community/index.php?login/" });
          return res;
        },
      ],
      ["POST", /login\/login$/, () => json({ status: "ok" }, 200, ["xf_user=3%2Ckey; path=/"])],
    ]);
    const [account] = await connect.verify({ forumUrl: "https://example.com/community/", login: "me", password: "pw" }, "ws");
    expect(account.providerAccountId).toBe("3@www.example.com/community");
    expect(account.meta?.forumUrl).toBe("https://www.example.com/community");
    expect(calls.slice(1).map((c) => c.url)).toEqual([
      "https://www.example.com/community/index.php?login/",
      "https://www.example.com/community/index.php?login/login",
    ]);
  });

  it("shows the forum's error for a wrong password", async () => {
    stubFetch([
      ["GET", /login\/$/, () => html("")],
      ["POST", /login\/login$/, () => json({ status: "error", errors: ["Incorrect password. Please try again."] }, 400)],
    ]);
    await expect(connect.verify({ forumUrl: FORUM, login: "me", password: "bad" }, "ws")).rejects.toThrow(/Incorrect password/);
  });

  it("refuses accounts with two-step login", async () => {
    stubFetch([
      ["GET", /login\/$/, () => html("")],
      ["POST", /login\/login$/, () => json({ status: "ok", redirect: `${FORUM}/login/two-step?remember=1` })],
    ]);
    await expect(connect.verify({ forumUrl: FORUM, login: "me", password: "pw" }, "ws")).rejects.toThrow(/two-step/);
  });

  it("refuses a site that isn't XenForo", async () => {
    stubFetch([["GET", /login\/$/, () => new Response("<html><body>hi</body></html>")]]);
    await expect(connect.verify({ forumUrl: FORUM, login: "me", password: "pw" }, "ws")).rejects.toThrow(/doesn't look like a XenForo/);
  });
});

describe("xenforo publish", () => {
  const thread = `${FORUM}/threads/hello.42/`;

  it("replies to a thread", async () => {
    const calls = stubFetch([
      ["GET", /index\.php\?threads\/42\/$/, () => html("", { loggedIn: true, csrf: "tok2" })],
      ["POST", /index\.php\?threads\/42\/add-reply$/, () => json({ status: "ok", redirect: `${FORUM}/threads/hello.42/post-99` })],
    ]);
    const result = await xenforo.publish(acct(), { text: "Hello forum", media: [] }, ctx({ target: thread }));
    expect(result.url).toBe(`${FORUM}/threads/hello.42/post-99`);
    const post = calls.find((c) => c.method === "POST")!;
    expect(Object.fromEntries(bodyOf(post))).toEqual({ _xfToken: "tok2", message: "Hello forum", _xfResponseType: "json" });
    expect(cookieOf(post)).toContain("xf_user=12,abc");
  });

  it("starts a thread with an uploaded image shown full size", async () => {
    const calls = stubFetch([
      ["GET", /index\.php\?forums\/7\/post-thread$/, () => html(ATTACH_FORM, { loggedIn: true, csrf: "tok3" })],
      ["POST", /\/attachments\/upload\?type=post&context\[node_id\]=7&hash=h123$/, () => json({ status: "ok", attachment: { attachment_id: 555 } })],
      ["POST", /index\.php\?forums\/7\/post-thread$/, () => json({ status: "ok", redirect: `${FORUM}/threads/new-thread.43/` })],
    ]);
    const result = await xenforo.publish(
      acct(),
      { text: "Look", media: [image('A "cat" [1]')] },
      ctx({ target: `${FORUM}/forums/art.7/`, title: "New thread" }),
    );
    expect(result.url).toBe(`${FORUM}/threads/new-thread.43/`);

    const upload = calls.find((c) => c.url.includes("attachments/upload"))!;
    const form = upload.init.body as FormData;
    expect((form.get("upload") as File).name).toBe("0b6a3c1e-1111-4222-8333-944455556666.png");
    expect(form.get("_xfToken")).toBe("tok3");

    const post = bodyOf(calls.at(-1)!);
    expect(post.get("title")).toBe("New thread");
    expect(post.get("message")).toBe('Look\n\n[ATTACH type="full" alt="A cat 1"]555[/ATTACH]');
    expect(post.get("attachment_hash")).toBe("h123");
    expect(JSON.parse(post.get("attachment_hash_combined")!)).toEqual({ type: "post", context: { node_id: 7 }, hash: "h123" });
  });

  it("refuses an upload URL on another site", async () => {
    stubFetch([
      ["GET", /threads\/42\/$/, () => html(ATTACH_FORM.replace("/attachments/upload", "https://evil.example/upload"), { loggedIn: true })],
    ]);
    await expect(xenforo.publish(acct(), { text: "x", media: [image()] }, ctx({ target: thread }))).rejects.toThrow(/another site/);
  });

  it("says so when the account can't attach files", async () => {
    stubFetch([["GET", /threads\/42\/$/, () => html("", { loggedIn: true })]]);
    await expect(xenforo.publish(acct(), { text: "x", media: [image()] }, ctx({ target: thread }))).rejects.toThrow(/attach files/);
  });

  it("retries flood control, since nothing was posted", async () => {
    stubFetch([
      ["GET", /threads\/42\/$/, () => html("", { loggedIn: true })],
      ["POST", /add-reply$/, () => json({ status: "error", errors: ["You must wait at least 12 seconds before performing this action."] }, 400)],
    ]);
    const err = await xenforo.publish(acct(), { text: "x", media: [] }, ctx({ target: thread })).catch((e) => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect(err.retryable).toBe(true);
  });

  it("never retries a failed post that might have gone through", async () => {
    stubFetch([
      ["GET", /threads\/42\/$/, () => html("", { loggedIn: true })],
      ["POST", /add-reply$/, () => new Response("<html>Server error</html>", { status: 502 })],
    ]);
    const err = await xenforo.publish(acct(), { text: "x", media: [] }, ctx({ target: thread })).catch((e) => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect(err.retryable).toBe(false);
  });

  it("takes a plain redirect as posted, unless it goes to the login page", async () => {
    let location = `${FORUM}/threads/hello.42/post-101`;
    stubFetch([
      ["GET", /threads\/42\/$/, () => html("", { loggedIn: true })],
      ["POST", /add-reply$/, () => new Response(null, { status: 303, headers: { Location: location } })],
    ]);
    const posted = await xenforo.publish(acct(), { text: "x", media: [] }, ctx({ target: thread }));
    expect(posted.url).toBe(location);
    location = `${FORUM}/login/`;
    await expect(xenforo.publish(acct(), { text: "x", media: [] }, ctx({ target: thread }))).rejects.toThrow(/login page/);
  });

  it("logs in again when the forum ended the session", async () => {
    let views = 0;
    const calls = stubFetch([
      [
        "GET",
        /threads\/42\/$/,
        () => {
          const first = views++ === 0;
          // The forum drops the dead cookie on the first view.
          return html("", { loggedIn: !first, cookies: first ? ["xf_user=; Max-Age=0; path=/"] : [] });
        },
      ],
      ["GET", /login\/$/, () => html("")],
      ["POST", /login\/login$/, () => json({ status: "ok", redirect: `${FORUM}/` }, 200, ["xf_user=12,new; path=/"])],
      ["POST", /add-reply$/, () => json({ status: "ok", redirect: `${FORUM}/threads/hello.42/post-100` })],
    ]);
    const result = await xenforo.publish(acct(), { text: "x", media: [] }, ctx({ target: thread }));
    expect(result.url).toBe(`${FORUM}/threads/hello.42/post-100`);
    const login = calls.find((c) => c.url.endsWith("login/login"))!;
    expect(bodyOf(login).get("password")).toBe("pw");
    expect(cookieOf(calls.at(-1)!)).toContain("xf_user=12,new");
  });

  it("asks for a reconnect when logging in again fails", async () => {
    stubFetch([
      ["GET", /threads\/42\/$/, () => html("")],
      ["GET", /login\/$/, () => html("")],
      ["POST", /login\/login$/, () => json({ status: "error", errors: ["Incorrect password. Please try again."] }, 400)],
    ]);
    const err = await xenforo.publish(acct(), { text: "x", media: [] }, ctx({ target: thread })).catch((e) => e);
    expect(err.reconnect).toBe(true);
    expect(err.message).toMatch(/Incorrect password/);
  });

  it("doesn't follow a redirect to another site with the forum's cookies", async () => {
    const calls = stubFetch([
      ["GET", /threads\/42\/$/, () => new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } })],
    ]);
    await expect(xenforo.publish(acct(), { text: "x", media: [] }, ctx({ target: thread }))).rejects.toThrow();
    expect(calls.every((c) => c.url.startsWith(FORUM))).toBe(true);
  });
});
