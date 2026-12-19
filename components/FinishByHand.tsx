"use client";

import { Check, Copy, Download, ExternalLink } from "lucide-react";
import { useState, useTransition } from "react";
import { markPosted } from "@/app/actions/posts";
import type { ComposerMedia } from "@/components/composer/types";
import { Card } from "@/components/ui";
import { NETWORKS, type NetworkId, type OptionField } from "@/lib/networks/catalog";
import { listOf, metaLabels } from "@/lib/networks/options";

interface FinishByHandProps {
  postTargetId: string;
  network: NetworkId;
  accountName: string;
  /** The account's client-safe meta, for its page and the names of its tiers. */
  meta: Record<string, unknown>;
  options: Record<string, string>;
  text: string;
  media: ComposerMedia[];
}

/** A due post on a network with no posting API: everything to paste there. */
export function FinishByHand({ postTargetId, network, accountName, meta, options, text, media }: FinishByHandProps) {
  const [pending, start] = useTransition();
  const { label, byHand, options: fields } = NETWORKS[network];
  const openUrl = typeof meta.profileUrl === "string" ? meta.profileUrl : byHand?.url;
  const set = fields.filter((f) => options[f.key]?.trim());
  const row = (f: OptionField) => (
    <Row
      key={f.key}
      label={f.label}
      value={shown(f, options[f.key], meta)}
      // Choices are picked over there, not pasted.
      copy={f.type === "text" || f.type === "textarea"}
    />
  );
  return (
    <Card
      title={`Finish on ${label}`}
      hint={`This post is due on ${accountName}. Copy it into ${label}, publish it there, then mark it as posted.`}
      aside={
        <div className="flex flex-wrap gap-2">
          <a href={openUrl} target="_blank" rel="noreferrer" className="btn">
            <ExternalLink className="size-4" />
            Open {label}
          </a>
          <button className="btn-primary" disabled={pending} onClick={() => start(() => markPosted(postTargetId))}>
            <Check className="size-4" />
            Mark as posted
          </button>
        </div>
      }
    >
      <dl className="space-y-4">
        {set.filter((f) => f.key === "title").map(row)}
        {text.trim() && <Row label="Text" value={text} copy />}
        {set.filter((f) => f.key !== "title").map(row)}
      </dl>
      {media.length > 0 && (
        <ul className="mt-5 space-y-3 border-t border-line pt-5">
          {media.map((m) => (
            <li key={m.mediaId} className="flex items-start gap-3">
              {m.kind === "video" ? (
                <video src={m.src} className="size-16 shrink-0 rounded-lg bg-soft object-cover" muted preload="metadata" />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={m.src} alt={m.altText} className="size-16 shrink-0 rounded-lg bg-soft object-cover" />
              )}
              <div className="min-w-0 flex-1 space-y-1 text-sm">
                <a href={m.src} download={m.originalName} className="link-btn inline-flex max-w-full items-center gap-1.5">
                  <Download className="size-4 shrink-0" />
                  <span className="truncate">Download {m.originalName}</span>
                </a>
                {m.altText && (
                  <dl>
                    <Row label="Alt text" value={m.altText} copy />
                  </dl>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** An option's value as the composer words it. */
function shown(field: OptionField, value: string, meta: Record<string, unknown>): string {
  const labels = field.choicesFromMeta
    ? metaLabels(meta, field.choicesFromMeta)
    : new Map((field.choices ?? []).map((c) => [c.value, c.label]));
  return (field.type === "multi" ? listOf(value) : [value]).map((v) => labels.get(v) ?? v).join(", ");
}

function Row({ label, value, copy }: { label: string; value: string; copy: boolean }) {
  const [result, setResult] = useState("");
  return (
    <div>
      <dt className="flex items-center gap-3 text-sm font-semibold text-muted">
        {label}
        {copy && (
          <button
            type="button"
            className="link-btn inline-flex items-center gap-1"
            aria-label={`Copy ${label.toLowerCase()}`}
            onClick={() =>
              navigator.clipboard.writeText(value).then(
                () => setResult("Copied"),
                () => setResult("Couldn't copy: select the text instead"),
              )
            }
          >
            <Copy className="size-3.5" />
            Copy
          </button>
        )}
        <span role="status" className="font-normal">
          {result}
        </span>
      </dt>
      <dd className="mt-0.5 whitespace-pre-wrap break-words">{value}</dd>
    </div>
  );
}
