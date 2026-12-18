import { existsSync, readFileSync } from "node:fs";
import type { NextConfig } from "next";

// The short commit hash, shown in Settings as the version. Read from .git
// directly because the Docker build stage has no git binary.
function gitCommit(): string {
  try {
    const head = readFileSync(".git/HEAD", "utf8").trim();
    const ref = head.startsWith("ref: ") ? head.slice(5) : "";
    const sha = !ref
      ? head
      : existsSync(`.git/${ref}`)
        ? readFileSync(`.git/${ref}`, "utf8")
        : readFileSync(".git/packed-refs", "utf8")
            .split("\n")
            .find((l) => l.endsWith(` ${ref}`))
            ?.split(" ")[0];
    return sha?.trim().slice(0, 7) || "unknown";
  } catch {
    return "unknown";
  }
}

// The UI is reached through `tailscale serve`, which forwards the public
// host. APP_URL is listed too in case a proxy rewrites it.
const appHost = process.env.APP_URL ? new URL(process.env.APP_URL).host : "";

const securityHeaders = [
  // ponytail: no script-src, which needs a nonce per request and so a dynamic
  // render of every page. Add it if Posty ever shows HTML it didn't write.
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
  // Sign-in links carry their token in the path.
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Browsers ignore this over plain http, so localhost installs are unaffected.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  headers: async () => [{ source: "/:path*", headers: securityHeaders }],
  env: { APP_VERSION: gitCommit() },
  serverExternalPackages: ["sharp", "postgres"],
  experimental: {
    serverActions: {
      bodySizeLimit: "2mb",
      allowedOrigins: appHost ? [appHost] : [],
    },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
