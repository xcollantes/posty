import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { logout } from "@/app/actions/library";
import { Logo } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { listWorkspaces } from "@/lib/workspaces";

export const metadata: Metadata = { title: "No workspaces" };

/** Where a member who isn't in any workspace lands. */
export default async function NoAccessPage() {
  const user = await requireUser();
  if ((await listWorkspaces()).length) redirect("/calendar");
  return (
    <main className="hero flex min-h-screen items-center justify-center px-4 py-12 text-white">
      <div className="w-full max-w-sm text-center">
        <Logo className="mx-auto size-12" />
        <h1 className="mt-6">No workspaces yet</h1>
        <p className="my-4 text-chrome-muted">
          {user.email} isn&apos;t in any workspace. Ask an owner to add you, then reload this page.
        </p>
        <form action={logout}>
          <button className="btn-primary">Sign out</button>
        </form>
      </div>
    </main>
  );
}
