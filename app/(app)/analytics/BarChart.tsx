type Bar = { label: string; value: number | null; posts: number };

const compact = new Intl.NumberFormat("en", { notation: "compact" });
const full = new Intl.NumberFormat("en");

/** The axis top: the next 1, 2 or 5 followed by zeros. Even, so its half is whole. */
function niceMax(max: number): number {
  const unit = 10 ** Math.floor(Math.log10(Math.max(max, 1)));
  return Math.max(2, [1, 2, 5, 10].map((n) => n * unit).find((n) => n >= max)!);
}

/** One series of columns. The table under it has the same numbers. */
export function BarChart({ bars, unit }: { bars: Bar[]; unit: string }) {
  const top = niceMax(Math.max(...bars.map((b) => b.value ?? 0)));
  const ticks = [...new Set([0, Math.floor((bars.length - 1) / 2), bars.length - 1])];
  return (
    <div className="flex gap-3 pt-2">
      <div className="flex h-48 flex-col justify-between text-right text-xs tabular-nums text-muted" aria-hidden>
        {[top, top / 2, 0].map((v) => (
          <span key={v} className="-my-2">
            {compact.format(v)}
          </span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div className="relative h-48 border-b border-line">
          <div className="absolute inset-x-0 top-0 border-t border-line" />
          <div className="absolute inset-x-0 top-1/2 border-t border-line" />
          <ol className="relative flex h-full gap-0.5">
            {bars.map((b, i) => (
              <li
                key={b.label}
                tabIndex={0}
                aria-label={`${b.label}: ${full.format(b.value ?? 0)} ${unit}, ${b.posts} posts`}
                className="group relative flex flex-1 items-end justify-center rounded-sm hover:bg-soft"
              >
                <span
                  className="w-full max-w-6 rounded-t bg-link"
                  // At least 2px, so a small number doesn't look like none.
                  style={{ height: `${((b.value ?? 0) / top) * 100}%`, minHeight: b.value ? 2 : 0 }}
                />
                <span
                  className={`card pointer-events-none absolute bottom-full z-10 mb-1 hidden whitespace-nowrap px-3 py-2 text-xs shadow-lg group-hover:block group-focus-visible:block ${
                    i < bars.length / 3 ? "left-0" : i > (bars.length * 2) / 3 ? "right-0" : ""
                  }`}
                  aria-hidden
                >
                  <strong className="block text-sm tabular-nums">
                    {full.format(b.value ?? 0)} {unit}
                  </strong>
                  <span className="text-muted">
                    {b.label}, {b.posts === 1 ? "1 post" : `${b.posts} posts`}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div className="mt-2 flex justify-between text-xs text-muted" aria-hidden>
          {ticks.map((i) => (
            <span key={i}>{bars[i].label}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
