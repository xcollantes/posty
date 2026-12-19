/**
 * Remove EXIF, GPS and other metadata from images uploaded before Posty did it
 * on upload. Safe to run again: clean files are skipped.
 *
 *   node dist/scripts/strip-metadata.mjs
 */
import { eq, like } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { mediaPath, stripMetadata } from "@/lib/media";

async function main() {
  const rows = await db.select().from(schema.media).where(like(schema.media.mime, "image/%"));
  let cleaned = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      const sizeBytes = await stripMetadata(mediaPath(row.fileName), row.mime);
      if (sizeBytes === null) continue;
      await db.update(schema.media).set({ sizeBytes }).where(eq(schema.media.mediaId, row.mediaId));
      cleaned++;
    } catch (e) {
      failed++;
      console.error(`${row.fileName} (${row.originalName}): ${(e as Error).message}`);
    }
  }
  console.log(`${rows.length} images checked, ${cleaned} cleaned, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
