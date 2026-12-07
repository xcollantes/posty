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

const nextConfig: NextConfig = {
  output: "standalone",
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
