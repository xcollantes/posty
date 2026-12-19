/** Minimal OpenGraph fetch for link cards (Bluesky, LinkedIn). */
import { fetchRemote, readUpTo } from "@/lib/fetch-remote";

export type OpenGraph = { url: string; title: string; description: string; image: string | null };

function meta(html: string, prop: string): string | null {
  const re = new RegExp(
    `<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`,
    "i",
  );
  const m = re.exec(html);
  return m ? decode(m[1] ?? m[2]) : null;
}

const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

const TIMEOUT_MS = 8000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Both fetches go through fetchRemote: the link comes from the post's text and
 * what it returns gets published, so it must not reach internal hosts.
 */
export async function fetchOpenGraph(
  link: string,
  opts: { allow?: (ip: string) => boolean } = {},
): Promise<OpenGraph | null> {
  try {
    const { body, url, contentType } = await fetchRemote(link, { ...opts, timeoutMs: TIMEOUT_MS });
    if (!contentType.includes("html")) {
      await body.cancel();
      return null;
    }
    const html = (await readUpTo(body, 500_000)).toString("utf8");
    const title = meta(html, "og:title") ?? /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() ?? link;
    const description = meta(html, "og:description") ?? meta(html, "description") ?? "";
    const image = meta(html, "og:image");
    return { url: link, title: decode(title), description, image: image ? new URL(image, url).toString() : null };
  } catch {
    return null;
  }
}

/** The bytes of a card's image, or null. A cut-off image fails to decode later. */
export async function fetchCardImage(url: string): Promise<Buffer | null> {
  try {
    return await readUpTo((await fetchRemote(url, { timeoutMs: TIMEOUT_MS })).body, MAX_IMAGE_BYTES);
  } catch {
    return null;
  }
}
