import type { Metadata } from "next";
import Link from "next/link";
import { importPostsForm } from "@/app/actions/posts";
import { ActionForm } from "@/components/ActionForm";
import { Card, Page } from "@/components/ui";
import { requireWorkspace } from "@/lib/workspaces";

export const metadata: Metadata = { title: "Import posts" };

const EXAMPLE = `text,accounts,scheduled_at,tags
"Hello, world",bluesky;mastodon,2027-01-15 09:00,launch
Just an idea,,,`;

export default async function ImportPage() {
  const { user, canPublish } = await requireWorkspace();
  return (
    <Page
      title="Import posts"
      description={
        <>
          Add many posts from a spreadsheet saved as CSV. They land in <Link href="/posts?status=drafts">Drafts</Link>{" "}
          unless you schedule them.
        </>
      }
    >
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Choose a file">
          <ActionForm action={importPostsForm} submitLabel="Import" className="space-y-4">
            <label className="block text-sm font-semibold">
              CSV file
              <input type="file" name="file" accept=".csv,text/csv" className="input mt-1.5" required />
            </label>
            <label className="flex items-start gap-2 text-sm font-semibold">
              <input type="checkbox" name="schedule" className="mt-1" />
              <span>
                {canPublish ? "Schedule posts that have a date" : "Send posts that have a date for approval"}
                <span className="block font-normal text-muted">Otherwise each is a draft that remembers its date.</span>
              </span>
            </label>
          </ActionForm>
        </Card>
        <Card title="Columns">
          <ul className="space-y-2 text-sm">
            <li>
              <code>text</code>: what the post says. The only one you need.
            </li>
            <li>
              <code>accounts</code>: networks separated by <code>;</code>. With several accounts on one network, add the
              name, like <code>bluesky:acme</code>.
            </li>
            <li>
              <code>scheduled_at</code>: like <code>2027-01-15 09:00</code>, in {user.timezone}.
            </li>
            <li>
              <code>tags</code>: separated by <code>;</code>. New ones are created.
            </li>
          </ul>
          <pre className="mt-4 overflow-x-auto rounded-xl bg-soft p-3 text-xs">{EXAMPLE}</pre>
          <p className="hint mt-3">Add images and videos to the drafts afterwards. If a row has a mistake, nothing is added.</p>
        </Card>
      </div>
    </Page>
  );
}
