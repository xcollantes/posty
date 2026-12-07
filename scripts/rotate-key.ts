/**
 * Re-wrap every workspace key under a new master key. Stop the app and
 * worker first, then point APP_KEY_FILE at the new key (README "Rotate the
 * master key").
 *
 *   node dist/scripts/rotate-key.mjs <old key file> <new key file>
 */
import { readKey } from "@/lib/crypto";
import { rewrapAll } from "@/lib/vault";

async function main() {
  const [oldFile, newFile] = process.argv.slice(2);
  if (!oldFile || !newFile) throw new Error("Usage: rotate-key <old key file> <new key file>");
  const n = await rewrapAll(readKey(oldFile), readKey(newFile));
  console.log(`re-wrapped ${n} workspace key(s). Now replace the key file with the new one and restart.`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
