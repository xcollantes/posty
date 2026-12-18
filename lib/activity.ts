import { desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/** What people did to a post, and how the post's history words it. */
export const ACTIVITY = {
  draft: "saved it as a draft",
  submit: "sent it for approval",
  schedule: "scheduled it",
  approve: "approved it",
  reschedule: "moved it to another time",
  retry: "retried it",
  delete: "deleted it",
} as const;

type Event = { workspaceId: string; userId: string; action: keyof typeof ACTIVITY; postId: string };

export async function logActivity(event: Event, conn: Pick<typeof db, "insert"> = db) {
  await conn.insert(schema.activityEvents).values(event);
}

export const postHistory = (postId: string) =>
  db
    .select({
      activityEventId: schema.activityEvents.activityEventId,
      action: schema.activityEvents.action,
      createdAt: schema.activityEvents.createdAt,
      name: schema.users.name,
    })
    .from(schema.activityEvents)
    .leftJoin(schema.users, eq(schema.users.userId, schema.activityEvents.userId))
    .where(eq(schema.activityEvents.postId, postId))
    .orderBy(desc(schema.activityEvents.createdAt))
    .limit(20);
