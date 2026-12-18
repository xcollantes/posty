import path from "node:path";
import { Storage } from "@google-cloud/storage";
import type { MediaItem } from "@/lib/media";
import { getCredential } from "@/lib/vault";

// Reason: Meta and Google fetch the file while creating the post, within minutes.
const SIGNED_URL_TTL_MS = 60 * 60 * 1000;

type GcsCreds = { bucket: string; clientEmail: string; privateKey: string };

/**
 * A URL the network (Instagram, Threads, Facebook video, Google Business
 * Profile) can fetch the file from.
 * When the workspace has a media bucket set (Accounts → Media bucket), the
 * file is copied to that private bucket and a short-lived signed URL is
 * returned, so nothing on the host is public. Otherwise it falls back to the
 * PUBLIC_MEDIA_URL link.
 */
export async function fetchUrl(workspaceId: string, item: MediaItem): Promise<string> {
  const gcs = await getCredential<GcsCreds>(workspaceId, "gcs");
  if (!gcs) return item.url;
  // Reason: only the email and key, so nothing else in a key file can steer
  // where the library fetches tokens from. One client per call: each
  // workspace has its own key.
  const storage = new Storage({ credentials: { client_email: gcs.clientEmail, private_key: gcs.privateKey } });
  const bucket = storage.bucket(gcs.bucket);
  const name = path.basename(item.path);
  await bucket.upload(item.path, { destination: name, metadata: { contentType: item.mime } });
  const [url] = await bucket.file(name).getSignedUrl({
    version: "v4",
    action: "read",
    expires: Date.now() + SIGNED_URL_TTL_MS,
  });
  return url;
}
