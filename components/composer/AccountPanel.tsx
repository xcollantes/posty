"use client";

import { ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import { NETWORKS, type OptionField } from "@/lib/networks/catalog";
import { listOf } from "@/lib/networks/options";
import { Avatar } from "./Preview";
import type { ComposerAccount } from "./types";

/** ISO → value for <input type="datetime-local"> in the browser's timezone. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

type Values = Record<string, string>;

export function AccountPanel({
  account,
  custom,
  onCustom,
  values,
  onOption,
  children,
}: {
  account: ComposerAccount;
  custom: boolean;
  onCustom: (on: boolean) => void;
  values: Values;
  onOption: (key: string, value: string) => void;
  children: ReactNode;
}) {
  const info = NETWORKS[account.network];
  const missing = info.options.some((f) => f.required && !values[f.key]?.trim());
  // Open by default when something needs filling in; afterwards only the user toggles it.
  const [open, setOpen] = useState(missing || custom);
  const sections = [...new Set(info.options.flatMap((f) => f.section ?? []))];
  const inputs = (section?: string) =>
    info.options
      .filter((f) => f.section === section)
      .map((f) => (
        <OptionInput key={f.key} field={f} account={account} value={values[f.key] ?? ""} onChange={(v) => onOption(f.key, v)} />
      ));
  return (
    <details className="group" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-5 py-3 text-sm [&::-webkit-details-marker]:hidden">
        <Avatar account={account} size={22} />
        <span className="font-semibold">{info.label}</span>
        <span className="text-muted">{account.name}</span>
        {custom && <span className="chip bg-link/12 text-link">own text</span>}
        {missing && <span className="chip bg-danger/12 text-danger">needs details</span>}
        <ChevronDown className="ml-auto size-4 text-muted transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-4 px-5 pb-5 pt-1">
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" checked={custom} onChange={(e) => onCustom(e.target.checked)} />
          Use different text and media for this account
        </label>
        {children}
        {inputs()}
        {sections.map((section) => (
          <Section
            key={section}
            title={section}
            used={info.options.filter((f) => f.section === section && isSet(f, values[f.key])).length}
          >
            {inputs(section)}
          </Section>
        ))}
      </div>
    </details>
  );
}

/** Has the user changed this from what the form starts with? */
const isSet = (field: OptionField, value = "") =>
  value.trim() !== "" && value !== (field.default ?? (field.type === "checkbox" ? "false" : ""));

function Section({ title, used, children }: { title: string; used: number; children: ReactNode }) {
  const [open, setOpen] = useState(used > 0);
  return (
    <details
      className="group/section rounded-xl border border-line"
      open={open}
      onToggle={(e) => {
        // Reason: React bubbles toggle events, so this would also close the account's panel.
        e.stopPropagation();
        setOpen(e.currentTarget.open);
      }}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        {title}
        {used > 0 && <span className="chip bg-link/12 text-link">{used} set</span>}
        <ChevronDown className="ml-auto size-4 text-muted transition-transform group-open/section:rotate-180" />
      </summary>
      <div className="space-y-4 px-4 pb-4 pt-1">{children}</div>
    </details>
  );
}

function OptionInput({
  field,
  account,
  value,
  onChange,
}: {
  field: OptionField;
  account: ComposerAccount;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = `${account.socialAccountId}-${field.key}`;
  const choices = field.choicesFromMeta
    ? ((account.meta[field.choicesFromMeta] as { value: string; label: string }[] | undefined) ?? [])
    : (field.choices ?? []);
  const label = (
    <>
      {field.label}
      {field.required && <span className="font-normal text-muted"> (required)</span>}
    </>
  );
  const notes = (
    <>
      {field.help && <p className="hint mt-1">{field.help}</p>}
      {field.choicesFromMeta && choices.length === 0 && (
        <p className={`mt-1 ${field.required ? "text-danger" : "text-muted"}`}>
          None found. Use Refresh on the Accounts page.
        </p>
      )}
    </>
  );

  if (field.type === "checkbox") {
    return (
      <div className="max-w-md text-sm">
        <label className="flex w-fit cursor-pointer items-center gap-2 font-semibold">
          <input id={id} type="checkbox" checked={value === "true"} onChange={(e) => onChange(String(e.target.checked))} />
          {label}
        </label>
        {notes}
      </div>
    );
  }

  if (field.type === "multi") {
    const picked = listOf(value);
    // Reason: a picked folder that's gone since must still show, or it couldn't be unticked.
    const gone = picked.filter((v) => !choices.some((c) => c.value === v)).map((v) => ({ value: v, label: "No longer available" }));
    return (
      <fieldset className="max-w-md text-sm">
        <legend className="mb-1.5 font-semibold">{label}</legend>
        <div className="flex flex-wrap gap-2">
          {[...choices, ...gone].map((c) => (
            <label key={c.value} className="pill-check">
              <input
                type="checkbox"
                checked={picked.includes(c.value)}
                onChange={(e) =>
                  onChange((e.target.checked ? [...picked, c.value] : picked.filter((v) => v !== c.value)).join(","))
                }
              />
              {c.label}
            </label>
          ))}
        </div>
        {notes}
      </fieldset>
    );
  }

  return (
    <div className="max-w-md text-sm">
      <label htmlFor={id} className="mb-1.5 block font-semibold">
        {label}
      </label>
      {field.type === "select" ? (
        <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
          {!field.default && <option value="">Choose…</option>}
          {choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      ) : field.type === "textarea" ? (
        <textarea id={id} className="input" rows={field.section ? 4 : 2} value={value} onChange={(e) => onChange(e.target.value)} />
      ) : field.type === "datetime" ? (
        <input
          id={id}
          type="datetime-local"
          className="input w-auto"
          value={toLocalInput(value)}
          onChange={(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : "")}
        />
      ) : (
        <input id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)} />
      )}
      {notes}
    </div>
  );
}
