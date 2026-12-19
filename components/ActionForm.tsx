"use client";

import { useActionState } from "react";
import { ensureStepUp } from "@/components/StepUp";

type State = { error?: string; ok?: string } | undefined;

/** A <form> bound to a server action that returns {error|ok}. */
export function ActionForm({
  action,
  children,
  className,
  submitLabel = "Save",
  stepUp = false,
}: {
  action: (prev: State, form: FormData) => Promise<State>;
  children?: React.ReactNode;
  className?: string;
  submitLabel?: string;
  /** Confirm it's you with a passkey first (the action checks it too). */
  stepUp?: boolean;
}) {
  const [state, formAction, pending] = useActionState(async (prev: State, form: FormData): Promise<State> => {
    if (stepUp) {
      const confirmed = await ensureStepUp();
      if (confirmed.error) return confirmed;
    }
    return action(prev, form);
  }, undefined);
  return (
    <form action={formAction} className={className ?? "space-y-3"}>
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={pending}>
          {pending ? "Saving…" : submitLabel}
        </button>
        {state?.error && <span role="alert" className="whitespace-pre-line text-sm text-danger">{state.error}</span>}
        {/* break-all: the ok message can carry a long sign-in link. */}
        {state?.ok && <span className="text-sm break-all text-ok">{state.ok}</span>}
      </div>
    </form>
  );
}

/** A small button for a bound server action (delete, remove…). */
export function ActionButton({
  action,
  label,
  title,
  confirm,
  className = "danger-btn text-sm",
  stepUp = false,
}: {
  action: () => Promise<unknown>;
  label: React.ReactNode;
  /** Tooltip and accessible name; required when the label is only an icon. */
  title?: string;
  confirm?: string;
  className?: string;
  /** Confirm it's you with a passkey first (the action checks it too). */
  stepUp?: boolean;
}) {
  const [state, formAction, pending] = useActionState(async (): Promise<State> => {
    const confirmed: State = stepUp ? await ensureStepUp() : undefined;
    return confirmed?.error ? confirmed : ((await action()) as State);
  }, undefined);
  return (
    <form
      action={formAction}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      <button className={className} title={title} aria-label={title} disabled={pending}>
        {label}
      </button>
      {state?.error && <p role="alert" className="mt-1 max-w-xs text-xs text-danger">{state.error}</p>}
    </form>
  );
}
