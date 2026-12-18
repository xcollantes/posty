import type { Metadata } from "next";
import { ChartColumn, Download } from "lucide-react";
import Link from "next/link";
import { Card, Page } from "@/components/ui";
import { lastDays, overTime, parseRange, publishedWithMetrics, sumTotals, totalsByNetwork, type Metric } from "@/lib/analytics";
import { NETWORKS, type NetworkId } from "@/lib/networks/catalog";
import { requireWorkspace } from "@/lib/workspaces";
import { BarChart } from "./BarChart";

export const metadata: Metadata = { title: "Analytics" };

const PRESETS = [
  [7, "7 days"],
  [30, "30 days"],
  [90, "90 days"],
  [365, "Year"],
] as const;
// The table's limit. Totals, the chart and the CSV cover every post.
const MAX_ROWS = 200;

export default async function AnalyticsPage({ searchParams }: PageProps<"/analytics">) {
  const { user, workspaceId } = await requireWorkspace();
  const sp = await searchParams;
  const range = parseRange(sp, user.timezone);
  const { from, to } = range;
  const rows = await publishedWithMetrics({ workspaceId, from: range.start, to: range.end });
  const totals = totalsByNetwork(rows);
  // Across every network, for the stat cards.
  const all = sumTotals(totals.values());
  const fmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: user.timezone });
  const num = (v: number | null) => (v === null ? <span className="text-muted">–</span> : v.toLocaleString("en"));
  const label = (network: string) => NETWORKS[network as NetworkId]?.label ?? network;
  const kpis = [
    ["Posts", "posts"],
    ["Views", "views"],
    ["Likes", "likes"],
    ["Comments", "comments"],
    ["Shares", "shares"],
  ] as const;
  const metric: Metric = kpis.find(([, key]) => key === sp.metric)?.[1] ?? (all.views === null ? "likes" : "views");
  const { step, bars } = overTime(rows, metric, range, user.timezone);
  const query = (changes: Record<string, string>) => new URLSearchParams({ from, to, metric, ...changes }).toString();

  return (
    <Page
      title="Analytics"
      description={
        <>
          Updated once a day for posts from the last 30 days. LinkedIn doesn&apos;t share numbers with personal apps,
          and X is off unless <code>X_METRICS=1</code> because X bills each read.
        </>
      }
    >
      <div className="card mb-6 flex flex-wrap items-center gap-3 p-4">
        <nav className="flex gap-1 rounded-xl bg-soft p-1" aria-label="Dates">
          {PRESETS.map(([days, name]) => {
            const preset = lastDays(days, user.timezone);
            return (
              <Link
                key={days}
                href={`/analytics?${query(preset)}`}
                aria-current={preset.from === from && preset.to === to ? "page" : undefined}
                className="rounded-lg px-3 py-1.5 text-sm font-semibold text-muted hover:text-fg hover:no-underline aria-[current=page]:bg-bg aria-[current=page]:text-fg aria-[current=page]:shadow-sm"
              >
                {name}
              </Link>
            );
          })}
        </nav>
        {/* key: the fields follow the dates when a preset is clicked. */}
        <form key={from + to} action="/analytics" className="flex flex-wrap items-center gap-2 text-sm">
          <input type="hidden" name="metric" value={metric} />
          <input type="date" name="from" aria-label="From" defaultValue={from} className="input w-auto" />
          to
          <input type="date" name="to" aria-label="To" defaultValue={to} className="input w-auto" />
          <button className="btn">Show</button>
        </form>
        {/* Not a Link: it's a download, which must not be prefetched. */}
        <a href={`/analytics/export?${query({})}`} className="btn sm:ml-auto" download>
          <Download className="size-4" />
          Export CSV
        </a>
      </div>
      {rows.length === 0 ? (
        <Card>
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <span className="grid size-12 place-items-center rounded-2xl bg-link/10 text-link">
              <ChartColumn className="size-6" />
            </span>
            <p className="text-muted">Nothing published in these dates.</p>
          </div>
        </Card>
      ) : (
        <div className="space-y-6">
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            {kpis.map(([name, key]) => (
              <li key={key}>
                <Link
                  href={`/analytics?${query({ metric: key })}`}
                  scroll={false}
                  aria-current={key === metric ? "true" : undefined}
                  title={`Show ${name.toLowerCase()} in the chart`}
                  className="card block p-4 text-fg hover:no-underline aria-[current=true]:ring-2 aria-[current=true]:ring-link"
                >
                  <span className="block text-xs font-semibold uppercase tracking-wider text-muted">{name}</span>
                  <span className="mt-1 block text-2xl font-extrabold tabular-nums">{num(all[key])}</span>
                </Link>
              </li>
            ))}
          </ul>

          <Card
            title={`${kpis.find(([, key]) => key === metric)![0]} per ${step}`}
            hint={metric === "posts" ? undefined : `By the ${step} each post went out. Numbers are up to the last update.`}
          >
            {all[metric] === null ? (
              <p className="hint">No network reported {metric} for these posts.</p>
            ) : (
              <BarChart bars={bars} unit={metric} />
            )}
          </Card>

          <Card title="By network" flush className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Network</th>
                    <th className="text-right">Posts</th>
                    <th className="text-right">Views</th>
                    <th className="text-right">Likes</th>
                    <th className="text-right">Comments</th>
                    <th className="text-right">Shares</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {[...totals].map(([network, t]) => (
                    <tr key={network}>
                      <td className="font-semibold">{label(network)}</td>
                      <td className="text-right">{t.posts}</td>
                      <td className="text-right">{num(t.views)}</td>
                      <td className="text-right">{num(t.likes)}</td>
                      <td className="text-right">{num(t.comments)}</td>
                      <td className="text-right">{num(t.shares)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card
            title="By post"
            hint={rows.length > MAX_ROWS ? `The newest ${MAX_ROWS} of ${rows.length}. The CSV has them all.` : undefined}
            flush
            className="overflow-hidden"
          >
            <div className="overflow-x-auto">
              <table className="data-table min-w-[760px]">
                <thead>
                  <tr>
                    <th className="w-20">Date</th>
                    <th>Post</th>
                    <th className="w-44">Where</th>
                    <th className="text-right">Views</th>
                    <th className="text-right">Likes</th>
                    <th className="text-right">Comments</th>
                    <th className="text-right">Shares</th>
                    <th className="text-right">Clicks</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {rows.slice(0, MAX_ROWS).map((r) => (
                    <tr key={r.postTargetId}>
                      <td className="whitespace-nowrap">{r.publishedAt ? fmt.format(r.publishedAt) : ""}</td>
                      <td className="max-w-xs truncate">
                        {r.url ? (
                          <a href={r.url} target="_blank" rel="noreferrer">
                            {r.text || "(media only)"}
                          </a>
                        ) : (
                          r.text
                        )}
                      </td>
                      <td className="whitespace-nowrap">
                        {label(r.network)} <span className="text-muted">{r.account}</span>
                      </td>
                      <td className="text-right">{num(r.views)}</td>
                      <td className="text-right">{num(r.likes)}</td>
                      <td className="text-right">{num(r.comments)}</td>
                      <td className="text-right">{num(r.shares)}</td>
                      <td className="text-right">{num(r.clicks)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </Page>
  );
}
