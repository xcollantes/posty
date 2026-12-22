"use client";

import { LinkIcon, Pause, Play, RefreshCw, Unplug } from "lucide-react";
import { useState, useTransition } from "react";
import {
  connectWithForm,
  deleteCredentials,
  disconnectAccount,
  moveAccount,
  refreshAccount,
  saveCredentials,
  saveDeviantArtSession,
  setAccountActive,
} from "@/app/actions/accounts";
import { ensureStepUp } from "@/components/StepUp";
import type { CredentialField } from "@/lib/networks/catalog";

type Field = { name: string; label: string; type?: string; placeholder?: string; help?: string };

/** Networks that connect with a credential form (Bluesky app password). */
export function FormConnect({ network, fields }: { network: string; fields: Field[] }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div>
      <form
        className="flex flex-wrap items-end gap-2"
        action={(form) =>
          start(async () => {
            setError(null);
            const values = Object.fromEntries(fields.map((f) => [f.name, String(form.get(f.name) ?? "")]));
            const res = await connectWithForm(network, values);
            if (res.error) setError(res.error);
          })
        }
      >
        {fields.map((f) => (
          <label key={f.name} className="text-sm font-semibold">
            {f.label}
            <input
              name={f.name}
              type={f.type ?? "text"}
              placeholder={f.placeholder}
              className="input mt-1.5 block w-48"
              autoComplete="off"
              required={!f.label.includes("optional")}
            />
          </label>
        ))}
        <button className="btn" disabled={pending}>
          {pending ? "Connecting…" : "Connect"}
        </button>
      </form>
      {fields
        .filter((f) => f.help)
        .map((f) => (
          <p key={f.name} className="hint mt-1">
            {f.help}
          </p>
        ))}
      {error && <p className="mt-1 text-sm text-danger">{error}</p>}
    </div>
  );
}

/** OAuth networks that need input first (Mastodon instance). */
export function OAuthPreForm({ network, fields }: { network: string; fields: Field[] }) {
  return (
    <form method="GET" action={`/api/connect/${network}/start`} className="flex flex-wrap items-end gap-2">
      {fields.map((f) => (
        <label key={f.name} className="text-sm font-semibold">
          {f.label}
          <input name={f.name} placeholder={f.placeholder} className="input mt-1.5 block w-56" required />
        </label>
      ))}
      <button className="btn">Connect</button>
    </form>
  );
}

export function AccountRowActions({
  socialAccountId,
  isActive,
  reconnectHref,
  moveTo,
}: {
  socialAccountId: string;
  isActive: boolean;
  reconnectHref: string | null;
  /** The other workspaces this account can move to. */
  moveTo: { workspaceId: string; name: string }[];
}) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const toggleLabel = isActive ? "Pause" : "Resume";
  return (
    <div>
      <div className="flex gap-0.5">
        <button
          className="icon-btn"
          aria-label="Refresh"
          title="Refresh"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const res = await refreshAccount(socialAccountId);
              setMessage(res.error ?? null);
            })
          }
        >
          <RefreshCw className="size-4" />
        </button>
        {reconnectHref && (
          <a href={reconnectHref} className="icon-btn" aria-label="Reconnect" title="Reconnect">
            <LinkIcon className="size-4" />
          </a>
        )}
        <button
          className="icon-btn"
          aria-label={toggleLabel}
          title={toggleLabel}
          disabled={pending}
          onClick={() => start(() => setAccountActive(socialAccountId, !isActive))}
        >
          {isActive ? <Pause className="size-4" /> : <Play className="size-4" />}
        </button>
        <button
          className="icon-btn icon-btn-danger"
          aria-label="Disconnect"
          title="Disconnect"
          disabled={pending}
          onClick={() => {
            if (window.confirm("Disconnect this account? Its scheduled posts to this account are removed.")) {
              start(async () => {
                const confirmed = await ensureStepUp();
                const res = confirmed.error ? confirmed : await disconnectAccount(socialAccountId);
                setMessage(res.error ?? null);
              });
            }
          }}
        >
          <Unplug className="size-4" />
        </button>
      </div>
      {moveTo.length > 0 && (
        <select
          aria-label="Move to workspace"
          className="input mt-1 w-full py-1 text-xs"
          value=""
          disabled={pending}
          onChange={(e) => {
            const to = e.target.value;
            const name = moveTo.find((w) => w.workspaceId === to)?.name;
            const ok = window.confirm(
              `Move this account to ${name}? Its login is deleted, so you'll need to reconnect it there.`,
            );
            if (!ok) return;
            start(async () => {
              const res = await moveAccount(socialAccountId, to);
              setMessage(res.error ?? null);
            });
          }}
        >
          <option value="">Move to…</option>
          {moveTo.map((w) => (
            <option key={w.workspaceId} value={w.workspaceId}>
              {w.name}
            </option>
          ))}
        </select>
      )}
      {message && <p className="mt-1 max-w-xs text-xs text-danger">{message}</p>}
    </div>
  );
}

/** The saved DeviantArt session that lets Posty finish tier posts. */
export function TierPosts({ socialAccountId, savedAt }: { socialAccountId: string; savedAt: string | null }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const save = (file: File | null) =>
    start(async () => {
      setError(null);
      const confirmed = await ensureStepUp();
      const res = confirmed.error ? confirmed : await saveDeviantArtSession(socialAccountId, file && (await file.text()));
      setError(res.error ?? null);
    });
  return (
    <details className="basis-full text-sm">
      <summary className="cursor-pointer font-semibold">Tier posts: {savedAt ? `on since ${savedAt}` : "finish by hand"}</summary>
      <p className="hint mt-1">
        Upload a saved DeviantArt session and Posty can submit posts to your subscription tiers itself
        (docs/deviantart.md has the steps). It&apos;s a login to your account, so delete the file afterwards.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="font-semibold">
          {savedAt ? "Replace the session" : "Session file"}
          <input
            type="file"
            accept="application/json,.json"
            className="input mt-1 block"
            disabled={pending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Cleared so the same file can be picked again after an error.
              e.target.value = "";
              if (file) save(file);
            }}
          />
        </label>
        {savedAt && (
          <button type="button" className="danger-btn text-sm" disabled={pending} onClick={() => save(null)}>
            Remove
          </button>
        )}
      </div>
      {error && <p role="alert" className="mt-1 text-danger">{error}</p>}
    </details>
  );
}

const NEEDS_STEP_UP = "Confirm it's you with your passkey, then try again.";

/**
 * App credentials for one network (or the media bucket) in one workspace.
 * Write-only: fields start empty, and a blank field keeps the stored value.
 */
export function CredentialForm({
  workspaceId,
  provider,
  label,
  fields,
  isSet,
}: {
  workspaceId: string;
  provider: string;
  label: string;
  fields: CredentialField[];
  isSet: boolean;
}) {
  const [message, setMessage] = useState<{ error?: string; ok?: string }>({});
  const [pending, start] = useTransition();

  // Reason: onSubmit, not <form action>, which resets the form even when
  // saving fails and would throw away what was typed.
  const save = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    start(async () => {
      setMessage({});
      const confirmed = await ensureStepUp();
      if (confirmed.error) return setMessage(confirmed);
      const values = Object.fromEntries(fields.map((f) => [f.name, String(data.get(f.name) ?? "")]));
      const res = await saveCredentials(workspaceId, provider, values);
      if (!res.ok) return setMessage({ error: res.error ?? NEEDS_STEP_UP });
      form.reset();
      setMessage({ ok: "Saved" });
    });
  };

  const remove = () => {
    if (!window.confirm(`Delete the ${label} app credentials? Its accounts here can't connect or refresh until you add them again.`)) {
      return;
    }
    start(async () => {
      setMessage({});
      const confirmed = await ensureStepUp();
      if (confirmed.error) return setMessage(confirmed);
      const res = await deleteCredentials(workspaceId, provider);
      setMessage(res.ok ? {} : { error: res.error ?? NEEDS_STEP_UP });
    });
  };

  return (
    <form onSubmit={save} className="mt-2 space-y-2" autoComplete="off">
      {fields.map((f) => (
        <label key={f.name} className="block text-sm font-semibold">
          {f.label}
          {f.type === "boolean" ? (
            <select name={f.name} defaultValue={isSet ? "" : "false"} className="input mt-1">
              {isSet && <option value="">Unchanged</option>}
              <option value="false">{f.choices?.[0]}</option>
              <option value="true">{f.choices?.[1]}</option>
            </select>
          ) : f.type === "textarea" ? (
            <textarea
              name={f.name}
              rows={3}
              spellCheck={false}
              placeholder={isSet ? "Unchanged" : undefined}
              required={!isSet}
              className="input mt-1 font-mono text-xs"
            />
          ) : (
            <input
              name={f.name}
              type={f.type}
              placeholder={isSet ? "Unchanged" : undefined}
              required={!isSet}
              autoComplete={f.type === "password" ? "new-password" : "off"}
              className="input mt-1"
            />
          )}
          {f.help && <span className="hint mt-1 block font-normal">{f.help}</span>}
        </label>
      ))}
      {provider !== "gcs" && (
        <p className="hint">Switching to a different app means reconnecting this network&apos;s accounts.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </button>
        {isSet && (
          <button type="button" className="danger-btn text-sm" disabled={pending} onClick={remove}>
            Delete
          </button>
        )}
        {message.error && <span role="alert" className="text-sm text-danger">{message.error}</span>}
        {message.ok && <span className="text-sm text-ok">{message.ok}</span>}
      </div>
    </form>
  );
}
