import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchUrl } from "@/lib/gcs";
import type { MediaItem } from "@/lib/media";
import { buildCredential } from "@/lib/vault";

const upload = vi.fn(async () => {});
const getSignedUrl = vi.fn(async () => ["https://storage.googleapis.com/b/x.jpg?X-Goog-Signature=s"]);
const storageOptions = vi.fn();
vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    constructor(options: unknown) {
      storageOptions(options);
    }
    bucket = () => ({ upload, file: () => ({ getSignedUrl }) });
  },
}));

// One workspace has a bucket, every other has none.
const getCredential = vi.fn(async (workspaceId: string, provider: string) =>
  workspaceId === "ws-bucket" && provider === "gcs"
    ? { bucket: "b", clientEmail: "posty@p.iam.gserviceaccount.com", privateKey: "-----BEGIN PRIVATE KEY-----" }
    : null,
);
vi.mock("@/lib/vault", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/vault")>()),
  getCredential: (ws: string, p: string) => getCredential(ws, p),
}));

const item = {
  mediaId: "x", kind: "image", mime: "image/jpeg", path: "/data/media/x.ig.jpg",
  url: "https://media.example.com/media/x.ig.jpg", sizeBytes: 1, width: 1, height: 1,
  durationSeconds: null, altText: "",
} satisfies MediaItem;

afterEach(() => {
  vi.clearAllMocks();
});

describe("fetchUrl", () => {
  it("returns the PUBLIC_MEDIA_URL link when the workspace has no bucket", async () => {
    expect(await fetchUrl("ws-none", item)).toBe(item.url);
    expect(upload).not.toHaveBeenCalled();
  });

  it("uploads to the workspace's bucket with only its email and key", async () => {
    const url = await fetchUrl("ws-bucket", item);
    expect(storageOptions).toHaveBeenCalledWith({
      credentials: { client_email: "posty@p.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----" },
    });
    expect(upload).toHaveBeenCalledWith(item.path, {
      destination: "x.ig.jpg",
      metadata: { contentType: "image/jpeg" },
    });
    expect(getSignedUrl).toHaveBeenCalledWith(expect.objectContaining({ version: "v4", action: "read" }));
    expect(url).toContain("X-Goog-Signature");
  });
});

describe("media bucket credentials", () => {
  const key = (extra: object = {}) =>
    JSON.stringify({
      type: "service_account",
      project_id: "p",
      private_key_id: "kid",
      private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
      client_email: "posty@p.iam.gserviceaccount.com",
      token_uri: "https://evil.example/token",
      ...extra,
    });

  it("keeps only the bucket, email and private key", () => {
    expect(buildCredential("gcs", { bucket: "posty-media-1", serviceAccountKey: key() }, null)).toEqual({
      data: {
        bucket: "posty-media-1",
        clientEmail: "posty@p.iam.gserviceaccount.com",
        privateKey: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
      },
    });
  });

  it("rejects other key types, like external_account", () => {
    const res = buildCredential("gcs", { bucket: "b-1", serviceAccountKey: key({ type: "external_account" }) }, null);
    expect(res).toHaveProperty("error");
  });

  it("doesn't echo bad JSON back", () => {
    const res = buildCredential("gcs", { bucket: "b-1", serviceAccountKey: "{not json SECRET-PART" }, null);
    expect(res).toHaveProperty("error");
    expect(JSON.stringify(res)).not.toContain("SECRET-PART");
  });

  it("rejects a bad bucket name", () => {
    expect(buildCredential("gcs", { bucket: "Bad Bucket!", serviceAccountKey: key() }, null)).toEqual({
      error: "That isn't a valid bucket name",
    });
  });
});
