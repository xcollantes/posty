/**
 * Run database migrations, move secrets into the per-workspace vault, then
 * seed the first admin from ADMIN_EMAIL when no user exists. Runs before the
 * app server starts; any failure exits 1 so the server never starts. Each
 * step is safe to run again.
 */
import path from "node:path";
import { count } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { keyFor } from "@/lib/crypto";
import { db, schema } from "@/lib/db";
import { checkKek, importEnvCredentials, migrateLegacySecrets } from "@/lib/vault";

// Settings that now live in the vault (or, for APP_KEY, in APP_KEY_FILE).
const LEFTOVER = /^(APP_KEY|\w+_CLIENT_(ID|SECRET)|INSTAGRAM_CONFIG_ID|PINTEREST_API_BASE|GCS_BUCKET|GOOGLE_APPLICATION_CREDENTIALS)$/;

async function main() {
  keyFor("wrap"); // fail fast on a missing or short key file
  await migrate(db, { migrationsFolder: path.resolve(process.env.MIGRATIONS_DIR ?? "drizzle") });
  console.log("migrations applied");
  await checkKek();

  const converted = await migrateLegacySecrets();
  if (converted) console.log(`re-encrypted the tokens of ${converted} account(s) with their workspace key`);
  for (const line of await importEnvCredentials()) console.log(`imported app credentials from .env: ${line}`);
  if (process.env.GCS_BUCKET) {
    console.log(
      "GCS_BUCKET isn't imported (the app can't read the key file): paste the bucket and key into " +
        "Accounts → Media bucket in each workspace that posts to Instagram, Threads or Facebook video.",
    );
  }
  const leftover = Object.keys(process.env).filter((k) => LEFTOVER.test(k) && process.env[k]);
  if (leftover.length) {
    console.warn(`these settings are no longer read; once Posty runs, remove them from .env: ${leftover.join(", ")}`);
  }

  const [{ n }] = await db.select({ n: count() }).from(schema.users);
  if (n === 0) {
    const email = process.env.ADMIN_EMAIL;
    if (!email) throw new Error("No users yet: set ADMIN_EMAIL");
    await db.insert(schema.users).values({
      email: email.toLowerCase(),
      name: email.split("@")[0],
      timezone: process.env.TZ || "UTC",
      role: "owner",
    });
    console.log(
      `created admin ${email}. Get a link to create your passkey with: ` +
        `docker compose exec app node dist/scripts/signin-link.mjs ${email}`,
    );
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
