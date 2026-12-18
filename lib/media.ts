import { randomUUID } from "node:crypto";
import { createWriteStream, openAsBlob } from "node:fs";
import { mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { and, eq, inArray, sql } from "drizzle-orm";
import sharp from "sharp";
import { sign, unsign } from "@/lib/crypto";
import { db, schema } from "@/lib/db";
import { mediaDir, publicMediaBase } from "@/lib/env";

export const MIME_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
};
export const EXT_MIME = Object.fromEntries(
  Object.entries(MIME_EXT).map(([mime, ext]) => [ext, mime]),
);
EXT_MIME.jpeg = "image/jpeg";

/** Only names we generate: <uuid>[.ig].<ext>. Anything else is refused. */
export const MEDIA_NAME_RE = /^[0-9a-f-]{36}(\.ig)?\.(jpg|jpeg|png|webp|gif|mp4|mov)$/;

export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024; // 1 GB
export const MAX_ALT_TEXT = 1500;

export type MediaItem = {
  mediaId: string;
  kind: "image" | "video";
  mime: string;
  path: string;
  url: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  altText: string;
};

export const mediaPath = (fileName: string) => path.resolve(mediaDir(), fileName);
export const publicMediaUrl = (fileName: string) => `${publicMediaBase()}/media/${fileName}`;

type Row = typeof schema.media.$inferSelect;

export function toItem(row: Row): MediaItem {
  return {
    mediaId: row.mediaId,
    kind: row.mime.startsWith("video/") ? "video" : "image",
    mime: row.mime,
    path: mediaPath(row.fileName),
    url: publicMediaUrl(row.fileName),
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    durationSeconds: row.durationSeconds,
    altText: row.altText,
  };
}

/**
 * The image as it is when it's at most `maxBytes`, else shrunk to a JPEG
 * that is. Null when even the smallest JPEG is too big.
 */
export async function fitImage(item: MediaItem, maxBytes: number): Promise<Blob | null> {
  if (item.sizeBytes <= maxBytes) return openAsBlob(item.path, { type: item.mime });
  for (const quality of [85, 70, 55]) {
    const data = await sharp(item.path)
      .rotate()
      .resize(2000, 2000, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality })
      .toBuffer();
    if (data.length <= maxBytes) return new Blob([new Uint8Array(data)], { type: "image/jpeg" });
  }
  return null;
}

/** Load media rows by id, keeping the order of `ids`. */
export async function loadMedia(ids: string[]): Promise<MediaItem[]> {
  if (!ids.length) return [];
  const rows = await db.select().from(schema.media).where(inArray(schema.media.mediaId, ids));
  const byId = new Map(rows.map((r) => [r.mediaId, r]));
  return ids.flatMap((id) => (byId.has(id) ? [toItem(byId.get(id)!)] : []));
}

/** Which of these ids aren't files in this workspace. */
export async function unknownMedia(ids: string[], workspaceId: string): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await db
    .select({ id: schema.media.mediaId })
    .from(schema.media)
    .where(and(inArray(schema.media.mediaId, ids), eq(schema.media.workspaceId, workspaceId)));
  const found = new Set(rows.map((r) => r.id));
  return ids.filter((id) => !found.has(id));
}

type UploadInput = {
  workspaceId: string;
  body: ReadableStream<Uint8Array>;
  originalName: string;
  altText?: string;
  // Reason: the browser already knows video dimensions/duration, so we
  // take them from the client instead of shipping ffprobe.
  videoMeta?: { width?: number; height?: number; durationSeconds?: number };
};

/**
 * What a file really is, from its first 12 bytes. Browsers label files by
 * extension and remote servers can say anything, so neither label is used.
 */
export function sniffMime(head: Buffer): string | null {
  const text = (from: number, to: number) => head.toString("latin1", from, to);
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (text(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (text(0, 4) === "GIF8") return "image/gif";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "image/webp";
  const box = text(4, 8);
  if (box === "ftyp") {
    const brand = text(8, 12);
    // Reason: HEIC, AVIF and M4A share MP4's container but no network takes them as video.
    if (/^(hei|hev|mif|msf|avi|M4A|M4B|M4P)/.test(brand)) return null;
    return brand === "qt  " ? "video/quicktime" : "video/mp4";
  }
  // Older QuickTime files start straight in with one of these boxes.
  return ["moov", "mdat", "wide", "free", "skip"].includes(box) ? "video/quicktime" : null;
}

async function readHead(filePath: string): Promise<Buffer> {
  const file = await open(filePath);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(12), 0, 12, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

/**
 * Rewrite a still image without its EXIF, XMP, IPTC and text chunks, which can
 * hold where a photo was taken: not every network strips them. Returns the new
 * size, or null when there was nothing to remove and the file wasn't touched.
 */
export async function stripMetadata(filePath: string, mime: string): Promise<number | null> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) return null;
  const meta = await sharp(filePath).metadata();
  if (!meta.exif && !meta.xmp && !meta.iptc && !meta.comments?.length) return null;
  const isAnimated = (meta.pages ?? 1) > 1;
  // Reason: failOn none, so a slightly damaged photo still uploads.
  let img = sharp(filePath, { animated: isAnimated, failOn: "none" }).keepIccProfile();
  // The orientation tag goes too, so bake it in. sharp can't rotate animations.
  if (!isAnimated) img = img.rotate();
  if (mime === "image/jpeg") {
    img = img.jpeg({ quality: 95, chromaSubsampling: meta.chromaSubsampling === "4:4:4" ? "4:4:4" : "4:2:0" });
  } else if (mime === "image/webp") img = img.webp({ quality: 95 });
  else img = img.png();

  // MEDIA_NAME_RE refuses .tmp, and the rename swaps the file in one step.
  const tmp = `${filePath}.tmp`;
  try {
    const { size } = await img.toFile(tmp);
    await rename(tmp, filePath);
    return size;
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

export async function saveUpload(input: UploadInput): Promise<Row> {
  await mkdir(mediaDir(), { recursive: true });
  const mediaId = crypto.randomUUID();
  // Reason: the real extension isn't known until the bytes are in. MEDIA_NAME_RE
  // refuses .part, so a half-written file can't be served.
  const partPath = mediaPath(`${mediaId}.part`);
  let savedPath: string | null = null;

  let size = 0;
  const limit = new Transform({
    transform(chunk, _enc, done) {
      size += chunk.length;
      done(size > MAX_UPLOAD_BYTES ? new Error("File is larger than 1 GB") : null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(input.body as import("node:stream/web").ReadableStream),
      limit,
      createWriteStream(partPath),
    );

    const mime = sniffMime(await readHead(partPath));
    if (!mime) throw new Error("Unsupported file type: use JPEG, PNG, WebP, GIF, MP4 or MOV");

    let width = input.videoMeta?.width ?? null;
    let height = input.videoMeta?.height ?? null;
    if (mime.startsWith("image/")) {
      const meta = await sharp(partPath).metadata();
      width = meta.autoOrient?.width ?? meta.width ?? null;
      height = meta.autoOrient?.height ?? meta.height ?? null;
      size = (await stripMetadata(partPath, mime)) ?? size;
    }

    const fileName = `${mediaId}.${MIME_EXT[mime]}`;
    savedPath = mediaPath(fileName);
    await rename(partPath, savedPath);

    const [row] = await db
      .insert(schema.media)
      .values({
        workspaceId: input.workspaceId,
        mediaId,
        fileName,
        originalName: input.originalName.slice(0, 200),
        mime,
        sizeBytes: size,
        width,
        height,
        durationSeconds: input.videoMeta?.durationSeconds
          ? Math.round(input.videoMeta.durationSeconds)
          : null,
        altText: (input.altText ?? "").slice(0, MAX_ALT_TEXT),
      })
      .returning();
    return row;
  } catch (err) {
    await rm(partPath, { force: true });
    if (savedPath) await rm(savedPath, { force: true });
    throw err;
  }
}

const UPLOAD_PURPOSE = "media-upload";
export const UPLOAD_GRANT_SECONDS = 15 * 60;

/**
 * Lets the holder POST one file's bytes to /api/media without a session, for
 * clients that can run curl but have no cookie.
 * ponytail: reusable until it expires; store used grants if that ever matters.
 */
export const createUploadGrant = (workspaceId: string, name: string, altText = "") =>
  sign({ purpose: UPLOAD_PURPOSE, workspaceId, name, altText }, UPLOAD_GRANT_SECONDS);

/** The grant in `token`, or null. `purpose` keeps out tokens signed for anything else. */
export function readUploadGrant(token: string | null): { workspaceId: string; name: string; altText: string } | null {
  const grant = unsign<{ purpose?: string; workspaceId: string; name: string; altText: string }>(token ?? undefined);
  return grant?.purpose === UPLOAD_PURPOSE ? grant : null;
}

// Reason: Postgres takes a UUID in any case, but a text match doesn't. Through
// uuid, the id reads the way posts and ideas store it.
const likeId = (mediaId: string) => sql`'%' || ${mediaId}::uuid::text || '%'`;

/** SQL for "this post, or one account's version of it, uses this file". */
const postUses = (mediaId: string) => sql`(content::text like ${likeId(mediaId)}
  or exists (select 1 from post_targets t where t.post_id = posts.post_id and t.content_override::text like ${likeId(mediaId)}))`;

/**
 * Change a file's alt text. It's published with the post, so without
 * `canPublish` it can't change under an approved one (or a failed one, which
 * Retry sends as it is), and changing it makes an approver look again at a post
 * that's waiting.
 */
export async function setAltText(mediaId: string, altText: string, canPublish: boolean): Promise<{ row?: Row; error?: string }> {
  return db.transaction(async (tx) => {
    // Locked, so an approval can't land between the check and the change.
    const posts = await tx.execute<{ status: string }>(sql`
      select status from posts where status in ('pending_approval', 'scheduled', 'failed', 'partial') and ${postUses(mediaId)} for update`);
    if (!canPublish && posts.some((p) => p.status !== "pending_approval")) {
      return { error: "An approved post uses this file. Ask someone who can publish to change its alt text." };
    }
    await tx.execute(sql`update posts set updated_at = now() where status = 'pending_approval' and ${postUses(mediaId)}`);
    const [row] = await tx
      .update(schema.media)
      .set({ altText: altText.slice(0, MAX_ALT_TEXT) })
      .where(eq(schema.media.mediaId, mediaId))
      .returning();
    return row ? { row } : { error: "File not found" };
  });
}

/**
 * Delete a file unless an idea or a post that can still go out needs it.
 * Failed and partial posts count: Retry would otherwise publish them without it.
 */
export async function deleteMediaIfUnused(mediaId: string): Promise<{ error?: string }> {
  const [used] = await db.execute<{ n: number }>(sql`
    select (select count(*) from posts
      where status in ('draft', 'pending_approval', 'scheduled', 'failed', 'partial') and ${postUses(mediaId)})
      + (select count(*) from ideas where media_ids::text like ${likeId(mediaId)}) as n`);
  if (Number(used.n) > 0) return { error: "Used by an idea or a post that hasn't fully gone out" };
  const [row] = await db.delete(schema.media).where(eq(schema.media.mediaId, mediaId)).returning();
  if (row) await deleteMediaFiles(row.fileName);
  return {};
}

export async function deleteMediaFiles(fileName: string) {
  const base = fileName.replace(/\.[a-z0-9]+$/, "");
  await rm(mediaPath(fileName), { force: true });
  await rm(mediaPath(`${base}.ig.jpg`), { force: true });
}

/**
 * For networks that fetch a JPEG by URL. Returns the item unchanged when it
 * already is one that fits, otherwise a cached <uuid>.ig.jpg sibling.
 */
export async function asJpeg(item: MediaItem, maxBytes = Infinity): Promise<MediaItem> {
  if (item.kind !== "image" || (item.mime === "image/jpeg" && item.sizeBytes <= maxBytes)) return item;
  const fileName = `${item.mediaId}.ig.jpg`;
  const out = mediaPath(fileName);
  const cached = await stat(out).catch(() => null);
  if (!cached || cached.size > maxBytes) {
    let data = await sharp(item.path).rotate().flatten({ background: "#ffffff" }).jpeg({ quality: 90 }).toBuffer();
    if (data.length > maxBytes) {
      // An endless size, so fitImage can't hand back the original.
      const smaller = await fitImage({ ...item, sizeBytes: Infinity }, maxBytes);
      if (!smaller) throw new Error("An image is too big, even after shrinking it");
      data = Buffer.from(await smaller.arrayBuffer());
    }
    // Reason: another post may be sending the old copy right now.
    const tmp = `${out}.${randomUUID()}.part`;
    await writeFile(tmp, data);
    await rename(tmp, out);
  }
  const { size } = await stat(out);
  return { ...item, mime: "image/jpeg", path: out, url: publicMediaUrl(fileName), sizeBytes: size };
}

/** Parse a single-range `Range: bytes=a-b` header. Null means "serve whole file". */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | "invalid" {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "invalid";
  let start: number;
  let end: number;
  if (m[1] === "") {
    // suffix range: last N bytes
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start > end || start >= size ? "invalid" : { start, end };
}
