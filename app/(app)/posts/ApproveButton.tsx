"use client";

import { Check } from "lucide-react";
import { approvePost } from "@/app/actions/posts";
import { ActionButton } from "@/components/ActionForm";

/** `updatedAt` is the version on screen, so an edit made since can't be approved unseen. */
export function ApproveButton({ postId, updatedAt, goesNow }: { postId: string; updatedAt: string; goesNow: boolean }) {
  return (
    <ActionButton
      action={approvePost.bind(null, postId, updatedAt)}
      label={
        <>
          <Check className="size-4" />
          Approve
        </>
      }
      confirm={goesNow ? "Approve this post? It goes out right away." : undefined}
      className="btn text-sm"
    />
  );
}
