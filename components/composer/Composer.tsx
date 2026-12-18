"use client";

import { CalendarClock, Copy, ListPlus, Save, Send } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { duplicatePost, savePost, type SavePostInput } from "@/app/actions/posts";
import { Card } from "@/components/ui";
import type { PostPart, RepeatRule } from "@/lib/db/schema";
import { defaultOptions, maxCharsFor, NETWORKS, validatePart } from "@/lib/networks/catalog";
import { REPEATS } from "@/lib/repeat";
import { extractUrls } from "@/lib/text";
import { AccountPanel, toLocalInput } from "./AccountPanel";
import { PartsEditor, type Counter } from "./PartsEditor";
import { Avatar, Preview } from "./Preview";
import type {
  ComposerAccount,
  ComposerInitial,
  ComposerMedia,
  ComposerSnippet,
  ComposerTag,
} from "./types";

type Props = {
  /** Sent with the save, so a tab left open can't save into a workspace switched to elsewhere. */
  workspaceId: string;
  accounts: ComposerAccount[];
  library: ComposerMedia[];
  snippets: ComposerSnippet[];
  tags: ComposerTag[];
  initial: ComposerInitial;
  /** Next free queue slot (ISO), or null when the queue has no times. */
  nextSlot: string | null;
  /** The user's timezone, so server and browser format the slot the same way. */
  timezone: string;
  /** Without it, the post goes to someone who can approve it. */
  canPublish: boolean;
};

type When = "queue" | "time" | "now";

export function Composer({ workspaceId, accounts, library, snippets, tags, initial, nextSlot, timezone, canPublish }: Props) {
  const router = useRouter();
  const byId = useMemo(() => new Map(accounts.map((a) => [a.socialAccountId, a])), [accounts]);

  const [selected, setSelected] = useState<string[]>(
    initial.targets.map((t) => t.socialAccountId).filter((id) => byId.has(id)),
  );
  const [parts, setParts] = useState<PostPart[]>(initial.parts.length ? initial.parts : [{ text: "", mediaIds: [] }]);
  const [overrides, setOverrides] = useState<Record<string, PostPart[] | null>>(
    Object.fromEntries(initial.targets.map((t) => [t.socialAccountId, t.override?.parts ?? null])),
  );
  const [options, setOptions] = useState<Record<string, Record<string, string>>>(() =>
    Object.fromEntries(
      accounts.map((a) => [
        a.socialAccountId,
        { ...defaultOptions(a.network), ...(initial.targets.find((t) => t.socialAccountId === a.socialAccountId)?.options ?? {}) },
      ]),
    ),
  );
  const [tagIds, setTagIds] = useState<string[]>(initial.tagIds);
  const [when, setWhen] = useState<When>(initial.scheduledAt ? "time" : nextSlot ? "queue" : "time");
  const [time, setTime] = useState(toLocalInput(initial.scheduledAt));
  const [every, setEvery] = useState<RepeatRule["every"] | "">(initial.repeat?.every ?? "");
  const [until, setUntil] = useState(initial.repeat?.until ?? "");
  const [media, setMedia] = useState<Record<string, ComposerMedia>>(() =>
    Object.fromEntries(library.map((m) => [m.mediaId, m])),
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const selectedAccounts = selected.map((id) => byId.get(id)!).filter(Boolean);
  const effective = (id: string) => overrides[id] ?? parts;
  const addMedia = (m: ComposerMedia) => setMedia((all) => ({ ...all, [m.mediaId]: m }));
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  /** One counter per network (and per limit, e.g. two Mastodon instances). */
  const counterFor = (accts: ComposerAccount[]) => (text: string): Counter[] => {
    const seen = new Set<string>();
    return accts.flatMap((a) => {
      const info = NETWORKS[a.network];
      const max = maxCharsFor(a.network, a.meta);
      const key = `${a.network}:${max}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ label: info.label, count: info.count(text, a.meta), max }];
    });
  };

  // When the post goes out, for options that depend on it (Fanvue's expiry).
  const goesOut = when === "queue" ? nextSlot : when === "time" ? time : null;
  const at = goesOut ? new Date(goesOut).getTime() : undefined;
  const errors = [
    ...new Set(
      selectedAccounts.flatMap((a) => {
        const content = effective(a.socialAccountId);
        return (NETWORKS[a.network].threads ? content : content.slice(0, 1)).flatMap((part, i) =>
          validatePart(
            a.network,
            { text: part.text, media: part.mediaIds.map((id) => media[id]).filter(Boolean) },
            options[a.socialAccountId] ?? {},
            a.meta,
            { first: i === 0, at },
          ),
        );
      }),
    ),
  ];
  const notes = [...new Set(selectedAccounts.map((a) => NETWORKS[a.network].warning).filter(Boolean))] as string[];
  if (
    selectedAccounts.some(
      (a) => a.network === "x" && effective(a.socialAccountId).some((p) => extractUrls(p.text).length > 0),
    )
  ) {
    notes.unshift("This X post has a link, so it costs about $0.20 instead of $0.015.");
  }
  const reconnect = selectedAccounts.filter((a) => a.needsReconnect);

  function submit(asDraft: boolean) {
    setError(null);
    const mode: SavePostInput["mode"] = asDraft
      ? "draft"
      : when === "queue"
        ? "queue"
        : when === "now"
          ? "now"
          : "schedule";
    if (mode === "schedule" && !time) {
      setError("Pick a date and time.");
      return;
    }
    const input: SavePostInput = {
      workspaceId,
      postId: initial.postId,
      parts,
      targets: selected.map((id) => ({
        socialAccountId: id,
        override: overrides[id] ? { parts: overrides[id]! } : null,
        options: options[id] ?? {},
      })),
      tagIds,
      mode,
      scheduledAt: when === "time" && time ? new Date(time).toISOString() : null,
      repeat: every ? { every, until: until || null } : null,
    };
    startTransition(async () => {
      const res = await savePost(input);
      if (!res.ok) setError(res.error);
      else router.push(`/posts?status=${{ draft: "drafts", pending_approval: "approval", scheduled: "scheduled" }[res.status]}`);
    });
  }

  if (initial.readOnly) {
    return (
      <div className="space-y-6">
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>This post has already gone out, so it can&apos;t be edited. You can copy it into a new draft.</p>
            <button
              className="btn-primary"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  const id = await duplicatePost(initial.postId!);
                  if (id) router.push(`/compose/${id}`);
                })
              }
            >
              <Copy className="size-4" />
              Duplicate as draft
            </button>
          </div>
        </Card>
        <div className="grid gap-4 sm:grid-cols-2">
          {selectedAccounts.map((a) => (
            <Preview key={a.socialAccountId} account={a} parts={effective(a.socialAccountId)} media={media} />
          ))}
        </div>
      </div>
    );
  }

  const goLabel = !canPublish ? "Send for approval" : when === "queue" ? "Add to queue" : when === "now" ? "Post now" : "Schedule";
  const GoIcon = when === "queue" ? ListPlus : when === "now" ? Send : CalendarClock;
  const slotLabel = nextSlot
    ? new Intl.DateTimeFormat("en", {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: timezone,
      }).format(new Date(nextSlot))
    : "";

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_21rem]">
      <div className="min-w-0 space-y-6">
        <Card
          title="Post to"
          aside={
            accounts.length > 1 && (
              <button
                type="button"
                className="text-sm font-semibold text-link hover:underline"
                onClick={() =>
                  setSelected(selected.length === accounts.length ? [] : accounts.map((a) => a.socialAccountId))
                }
              >
                {selected.length === accounts.length ? "Clear" : "Select all"}
              </button>
            )
          }
        >
          {accounts.length === 0 ? (
            <p className="text-muted">
              No accounts connected yet. <Link href="/accounts">Connect one</Link> first.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {accounts.map((a) => (
                <label key={a.socialAccountId} className="pill-check">
                  <input
                    type="checkbox"
                    checked={selected.includes(a.socialAccountId)}
                    onChange={() => toggle(a.socialAccountId)}
                  />
                  <Avatar account={a} size={22} />
                  {NETWORKS[a.network].label}
                  <span className="font-normal text-muted">{a.name}</span>
                  {a.needsReconnect && <span className="chip bg-danger/12 text-danger">reconnect</span>}
                </label>
              ))}
            </div>
          )}
        </Card>

        <Card>
          <PartsEditor
            parts={parts}
            update={(fn) => setParts(fn)}
            allowThread={selectedAccounts.length > 0 && selectedAccounts.every((a) => NETWORKS[a.network].threads)}
            media={media}
            onMedia={addMedia}
            library={library}
            snippets={snippets}
            counters={counterFor(selectedAccounts.filter((a) => !overrides[a.socialAccountId]))}
          />
        </Card>

        {selectedAccounts.length > 0 && (
          <Card title="Per account" hint="Change the text for one account, or set its options." flush>
            <div className="divide-y divide-line">
              {selectedAccounts.map((a) => (
                <AccountPanel
                  key={a.socialAccountId}
                  account={a}
                  custom={!!overrides[a.socialAccountId]}
                  onCustom={(on) =>
                    setOverrides((o) => ({ ...o, [a.socialAccountId]: on ? structuredClone(parts) : null }))
                  }
                  values={options[a.socialAccountId] ?? {}}
                  onOption={(key, value) =>
                    setOptions((o) => ({ ...o, [a.socialAccountId]: { ...o[a.socialAccountId], [key]: value } }))
                  }
                >
                  {overrides[a.socialAccountId] && (
                    <PartsEditor
                      parts={overrides[a.socialAccountId]!}
                      update={(fn) =>
                        setOverrides((o) => ({ ...o, [a.socialAccountId]: fn(o[a.socialAccountId] ?? parts) }))
                      }
                      allowThread={NETWORKS[a.network].threads}
                      media={media}
                      onMedia={addMedia}
                      library={library}
                      snippets={snippets}
                      counters={counterFor([a])}
                    />
                  )}
                </AccountPanel>
              ))}
            </div>
          </Card>
        )}

        {tags.length > 0 && (
          <Card title="Tags">
            <div className="flex flex-wrap gap-2">
              {tags.map((t) => (
                <label key={t.tagId} className="pill-check">
                  <input
                    type="checkbox"
                    checked={tagIds.includes(t.tagId)}
                    onChange={() =>
                      setTagIds((ids) => (ids.includes(t.tagId) ? ids.filter((x) => x !== t.tagId) : [...ids, t.tagId]))
                    }
                  />
                  <span className="size-2.5 rounded-full" style={{ background: t.color }} />
                  {t.name}
                </label>
              ))}
            </div>
          </Card>
        )}

        <Card title="When">
          <div className="space-y-2">
            {nextSlot && (
              <label className="pill-check flex rounded-xl">
                <input type="radio" name="when" checked={when === "queue"} onChange={() => setWhen("queue")} />
                Next queue slot <span className="font-normal text-muted">{slotLabel}</span>
              </label>
            )}
            <label className="pill-check flex flex-wrap rounded-xl">
              <input type="radio" name="when" checked={when === "time"} onChange={() => setWhen("time")} />
              On
              <input
                type="datetime-local"
                aria-label="Date and time"
                className="input w-auto py-1"
                value={time}
                onChange={(e) => {
                  setTime(e.target.value);
                  setWhen("time");
                }}
              />
            </label>
            <label className="pill-check flex rounded-xl">
              <input type="radio" name="when" checked={when === "now"} onChange={() => setWhen("now")} />
              {canPublish ? "Now" : "As soon as it's approved"}
            </label>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3 text-sm font-semibold">
            <label className="flex items-center gap-2">
              Repeat
              <select
                className="input w-auto py-1"
                value={every}
                onChange={(e) => setEvery(e.target.value as RepeatRule["every"] | "")}
              >
                <option value="">Never</option>
                {Object.entries(REPEATS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {every && (
              <label className="flex items-center gap-2">
                Until
                <input type="date" className="input w-auto py-1" value={until} onChange={(e) => setUntil(e.target.value)} />
              </label>
            )}
          </div>
          {every && (
            <p className="hint mt-2">
              When this one is due, the next is added to Scheduled. Delete that one to stop. Some networks, like X, refuse
              the same text twice in a short time.
            </p>
          )}

          {(errors.length > 0 || reconnect.length > 0 || notes.length > 0) && selected.length > 0 && (
            <div className="mt-4 space-y-1 rounded-xl bg-soft p-3 text-sm" aria-live="polite">
              {errors.map((e) => (
                <p key={e} className="text-danger">
                  {e}
                </p>
              ))}
              {reconnect.map((a) => (
                <p key={a.socialAccountId} className="text-danger">
                  {a.name} ({NETWORKS[a.network].label}) needs to be reconnected before it can post.
                </p>
              ))}
              {notes.map((n) => (
                <p key={n} className="text-muted">
                  {n}
                </p>
              ))}
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-line pt-5">
            <button
              type="button"
              className="btn-primary"
              disabled={pending || selected.length === 0 || errors.length > 0}
              onClick={() => submit(false)}
            >
              <GoIcon className="size-4" />
              {pending ? "Saving…" : goLabel}
            </button>
            <button type="button" className="btn" disabled={pending} onClick={() => submit(true)}>
              <Save className="size-4" />
              Save as draft
            </button>
            {error && (
              <p role="alert" className="whitespace-pre-line text-sm text-danger">
                {error}
              </p>
            )}
          </div>
        </Card>
      </div>

      <aside className="min-w-0 lg:sticky lg:top-6 lg:self-start">
        <Card title="Preview">
          {selectedAccounts.length === 0 ? (
            <p className="hint">Pick an account to see the post as it will look there.</p>
          ) : (
            <div className="space-y-4">
              {selectedAccounts.map((a) => (
                <Preview key={a.socialAccountId} account={a} parts={effective(a.socialAccountId)} media={media} />
              ))}
            </div>
          )}
        </Card>
      </aside>
    </div>
  );
}
