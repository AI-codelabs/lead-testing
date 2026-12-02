import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/leadlogr/page-header";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowUpRight, ArrowDownRight, Minus, Download, Loader2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { downloadCsv, timestamp, toCsv } from "@/lib/csv";
import { toast } from "sonner";
import { useAccount } from "@/lib/account-context";
import { getIntegrationStatuses } from "@/lib/integrations.functions";
import { syncAdSpend } from "@/lib/ad-spend.functions";
import {
  getDashboardMetrics,
  getPerformanceBreakdown,
  type DashboardMetrics,
  type DashboardRange,
} from "@/lib/dashboard-metrics.functions";

type Trend = "up" | "down" | "flat";

const rangeLabel: Record<DashboardRange, string> = {
  7: "Last 7 days",
  30: "Last 30 days",
  90: "Last 90 days",
};

type StageKey = "total" | "open" | "expired" | "qualified" | "won";
type Stage = {
  key: StageKey;
  label: string;
  value: number;
  delta: number;
  swatch: string;
};

export const Route = createFileRoute("/app/dashboard")({
  staticData: { width: "wide" },
  head: () => ({ meta: [{ title: "Overview — Leadlogr" }] }),
  component: DashboardPage,
});

const nf = new Intl.NumberFormat("en-US");
const cf = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 0,
});

function fmtDelta(pct: number): string {
  if (pct === 0) return "No change";
  return `${pct > 0 ? "+" : ""}${pct}%`;
}
function trendOf(pct: number): Trend {
  if (pct > 0) return "up";
  if (pct < 0) return "down";
  return "flat";
}

function buildStages(m: DashboardMetrics): Stage[] {
  return [
    { key: "total", label: "Total", value: m.totals.total, delta: m.deltas.total, swatch: "bg-foreground" },
    { key: "open", label: "Open", value: m.totals.open, delta: m.deltas.open, swatch: "bg-stage-blue" },
    { key: "expired", label: "Expired", value: m.totals.expired, delta: m.deltas.expired, swatch: "bg-stage-red" },
    { key: "qualified", label: "Qualified", value: m.totals.qualified, delta: m.deltas.qualified, swatch: "bg-stage-amber" },
    { key: "won", label: "Won", value: m.totals.won, delta: m.deltas.won, swatch: "bg-stage-green" },
  ];
}

/**
 * The dashboard's background illustration.
 *
 * Deliberately only on this screen, so it reads as the overview's character
 * rather than app-wide wallpaper.
 *
 * Positioned from the left edge of the content area rather than the viewport:
 * a fixed element inside <main> paints above the sticky sidebar (both sit at
 * the same stack level, and this one comes later in the DOM), so it is kept
 * off the sidebar entirely instead of fought with z-index. It sits at z-0 and
 * the page content is lifted to z-10, because the shell's own background would
 * otherwise paint straight over a negative z-index layer.
 *
 * It runs at one strength the whole way down. It used to be held back across
 * the page header, because the only text on this page not sitting on an
 * opaque card is those three lines, and `text-muted-foreground` had just
 * 5.3:1 to give. The header now uses the `strong` tone instead, which carries
 * 5.0:1 even under the illustration at full strength — so the picture no
 * longer has to get out of its own way.
 */
/**
 * Exports the performance figures by week or by month.
 *
 * A CSV rather than a prettier format because the point is discussing it: the
 * rows land in whatever spreadsheet the meeting already has open, and every
 * period in the window gets a row even when it is empty, so a quiet week reads
 * as a quiet week rather than as missing data.
 */
function ExportMenu({ organizationId }: { organizationId: string | null }) {
  const fetchBreakdown = useServerFn(getPerformanceBreakdown);
  const [busy, setBusy] = useState<"week" | "month" | null>(null);

  const run = async (period: "week" | "month") => {
    if (!organizationId || busy) return;
    setBusy(period);
    try {
      const rows = await fetchBreakdown({ data: { organizationId, period, periods: 12 } });
      if (rows.length === 0) {
        toast.message("Nothing to export yet");
        return;
      }
      downloadCsv(
        `leadlogr-performance-${period}ly-${timestamp()}.csv`,
        toCsv(
          rows.map((r) => ({
            period: r.label,
            starting: r.start,
            leads: r.leads,
            qualified: r.qualified,
            won: r.won,
            won_value: r.wonValue.toFixed(2),
            spend: r.spend.toFixed(2),
            currency: r.currency,
            // Spelled out rather than left to the reader: these are the two
            // numbers the meeting is actually about.
            cost_per_lead: r.leads > 0 ? (r.spend / r.leads).toFixed(2) : "",
            return_on_ad_spend: r.spend > 0 ? (r.wonValue / r.spend).toFixed(2) : "",
          })),
        ),
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          disabled={!organizationId}
          className="text-sm font-medium px-3 py-2 rounded-md bg-card text-foreground ring-1 ring-border flex items-center gap-1.5 hover:bg-muted transition-colors disabled:opacity-40"
        >
          <Download className="size-3.5" />
          Export
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 p-1">
        <button
          onClick={() => run("week")}
          disabled={busy !== null}
          className="w-full text-left rounded px-2.5 py-2 text-sm hover:bg-muted disabled:opacity-50 transition-colors"
        >
          <div className="font-medium">{busy === "week" ? "Preparing…" : "Weekly overview"}</div>
          <div className="text-xs text-muted-foreground">Last 12 weeks</div>
        </button>
        <button
          onClick={() => run("month")}
          disabled={busy !== null}
          className="w-full text-left rounded px-2.5 py-2 text-sm hover:bg-muted disabled:opacity-50 transition-colors"
        >
          <div className="font-medium">{busy === "month" ? "Preparing…" : "Monthly overview"}</div>
          <div className="text-xs text-muted-foreground">Last 12 months</div>
        </button>
      </PopoverContent>
    </Popover>
  );
}

function DashboardBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-y-0 left-60 right-0 z-0 overflow-hidden"
    >
      <img
        src="/dashboard-bg-1920.webp"
        srcSet="/dashboard-bg-1280.webp 1280w, /dashboard-bg-1920.webp 1920w"
        sizes="calc(100vw - 15rem)"
        alt=""
        decoding="async"
        className="size-full object-cover object-center select-none opacity-[0.32] dark:opacity-[0.22]"
      />
    </div>
  );
}

function DashboardPage() {
  const [range, setRange] = useState<DashboardRange>(30);
  const { activeWorkspace } = useAccount();
  const organizationId = activeWorkspace.key;

  const fetchStatuses = useServerFn(getIntegrationStatuses);
  const fetchMetrics = useServerFn(getDashboardMetrics);
  const syncSpend = useServerFn(syncAdSpend);

  const { data: statuses } = useQuery({
    queryKey: ["integration-statuses", organizationId],
    queryFn: () => fetchStatuses({ data: { organizationId } }),
    enabled: !!organizationId,
    staleTime: 30_000,
  });

  const { data: metrics, isPending: metricsPending } = useQuery({
    queryKey: ["dashboard-metrics", organizationId, range],
    queryFn: () => fetchMetrics({ data: { organizationId, range } }),
    enabled: !!organizationId,
    staleTime: 15_000,
  });
  const loadingOverview = !organizationId || (metricsPending && !metrics);

  /**
   * Refreshes cached ad spend in the background.
   *
   * Deliberately not awaited before the figures render: the dashboard should
   * not wait on Google. The sync returns immediately while the cache is fresh,
   * and when it does fetch, the numbers appear on the next read.
   */
  const qc = useQueryClient();
  useEffect(() => {
    if (!organizationId) return;
    let cancelled = false;
    syncSpend({ data: { organizationId } })
      .then((r) => {
        if (!cancelled && r?.synced) {
          void qc.invalidateQueries({ queryKey: ["dashboard-metrics", organizationId] });
        }
      })
      .catch(() => {
        /* spend is additive; the rest of the dashboard stands without it */
      });
    return () => {
      cancelled = true;
    };
  }, [organizationId, syncSpend, qc]);

  const hasLeads = (metrics?.totals.total ?? 0) > 0;
  const adsConnected = !!statuses?.googleAdsConnected;
  const hasSpend = !!metrics?.hasSpend;

  const stages: Stage[] = metrics
    ? buildStages(metrics)
    : [
        { key: "total", label: "Total", value: 0, delta: 0, swatch: "bg-foreground" },
        { key: "open", label: "Open", value: 0, delta: 0, swatch: "bg-stage-blue" },
        { key: "expired", label: "Expired", value: 0, delta: 0, swatch: "bg-stage-red" },
        { key: "qualified", label: "Qualified", value: 0, delta: 0, swatch: "bg-stage-amber" },
        { key: "won", label: "Won", value: 0, delta: 0, swatch: "bg-stage-green" },
      ];

  return (
    <>
      <DashboardBackdrop />
      <div className="relative z-10">
        <PageHeader
          tone="strong"
          eyebrow="Overview"
          title="Overview"
          description="Real-time view of leads, conversions, and what's flowing back to your ad platforms."
          actions={
            <div className="flex items-center gap-2">
            <ExportMenu organizationId={organizationId} />
            <div className="flex items-center gap-1 rounded-md ring-1 ring-border bg-card p-1">
              {([7, 30, 90] as DashboardRange[]).map((r) => (
                <button
                  key={r}
                  onClick={() => setRange(r)}
                  className={`text-sm font-medium px-3 py-1.5 rounded-sm transition-colors ${
                    range === r
                      ? "bg-primary text-primary-foreground"
                      : "hover:bg-muted text-muted-foreground"
                  }`}
                >
                  {rangeLabel[r]}
                </button>
              ))}
            </div>
            </div>
          }
        />

        {loadingOverview && (
          <div className="mb-8 rounded-xl bg-card shadow-xs ring-1 ring-border p-10 text-center">
            <Loader2 className="size-6 text-muted-foreground mx-auto mb-3 animate-spin" />
            <h3 className="font-semibold">Loading your overview</h3>
            <p className="text-sm text-muted-foreground mt-1.5">
              Fetching leads and conversions for this workspace.
            </p>
          </div>
        )}

        <div className={`grid grid-cols-1 lg:grid-cols-5 gap-4 mb-8 ${loadingOverview ? "hidden" : ""}`}>
          <FunnelCard stages={stages} hasData={hasLeads} />
          <PerformanceCard
            wonValue={metrics?.wonValue ?? 0}
            wonDelta={metrics?.deltas.wonValue ?? 0}
            spend={metrics?.spend ?? 0}
            hasSpend={hasSpend}
            hasLeads={hasLeads}
            adsConnected={adsConnected}
          />
        </div>

        <div className="grid lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 rounded-xl bg-card shadow-xs ring-1 ring-border p-6">
            <div className="flex items-center justify-between mb-6">
              <div>
                <h3 className="font-semibold">Conversion volume</h3>
                <p className="text-xs text-muted-foreground">
                  Qualified and won leads over the selected period.
                </p>
              </div>
              <div className="flex items-center gap-3 text-[10px] font-medium uppercase tracking-widest text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <span className="size-1.5 rounded-full bg-foreground" /> Won
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="size-1.5 rounded-full bg-brand-accent" /> Qualified
                </span>
              </div>
            </div>
            {loadingOverview ? (
              <EmptyState className="h-48" message="Loading conversions…" />
            ) : hasLeads && metrics ? (
              <Chart data={metrics.chart} range={range} />
            ) : (
              <EmptyState
                className="h-48"
                message="Start a campaign to see conversions flow in"
              />
            )}
          </div>

          <div className="rounded-xl bg-card shadow-xs ring-1 ring-border p-6">
            <h3 className="font-semibold mb-1">Top sources</h3>
            <p className="text-xs text-muted-foreground mb-4">By leads received.</p>
            {loadingOverview ? (
              <EmptyState className="h-32" message="Loading sources…" />
            ) : metrics && metrics.sources.length > 0 ? (
              <div className="space-y-3">
                {metrics.sources.map((s) => (
                  <div key={s.name} className="flex items-center justify-between text-sm">
                    <div>
                      <div className="font-medium">{s.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {s.leads} leads · {s.conv} conv
                      </div>
                    </div>
                    <div className="text-sm font-mono text-foreground">
                      {s.wonValue > 0 ? cf.format(s.wonValue) : "—"}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState
                className="h-32"
                message="Connect an integration to rank your top sources"
              />
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function EmptyState({ message, className = "" }: { message: string; className?: string }) {
  return (
    <div
      className={`flex items-center justify-center rounded-md border border-dashed border-border bg-muted/30 px-4 text-center ${className}`}
    >
      <p className="text-sm text-muted-foreground">{message}</p>
    </div>
  );
}

function TrendChip({ delta, compact = false }: { delta: number; compact?: boolean }) {
  const trend = trendOf(delta);
  const Icon = trend === "up" ? ArrowUpRight : trend === "down" ? ArrowDownRight : Minus;
  const cls =
    trend === "up"
      ? "text-success"
      : trend === "down"
        ? "text-destructive"
        : "text-muted-foreground";
  return (
    <span
      className={`inline-flex items-center gap-0.5 ${cls} ${compact ? "text-[10px]" : "text-[11px]"} font-medium tabular-nums`}
    >
      <Icon className="size-3" strokeWidth={2.25} />
      {fmtDelta(delta)}
    </span>
  );
}

function FunnelCard({ stages, hasData }: { stages: Stage[]; hasData: boolean }) {
  const totalStage = stages.find((s) => s.key === "total")!;
  const total = totalStage.value;
  const funnelStages = stages.filter((s) => s.key !== "total");
  const dash = "—";

  return (
    <section className="lg:col-span-3 rounded-xl bg-card shadow-xs ring-1 ring-border p-5 flex flex-col gap-5">
      <header className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
            Lead Overview
          </div>
          <div className="flex items-baseline gap-3 mt-1">
            <h2 className="text-4xl font-semibold tracking-tight tabular-nums">
              {hasData ? nf.format(total) : dash}
            </h2>
            <span className="text-sm text-muted-foreground">
              {hasData
                ? "total leads"
                : "Connect an integration to start collecting leads"}
            </span>
            {hasData && <TrendChip delta={totalStage.delta} />}
          </div>
        </div>
      </header>

      <div className="space-y-2">
        <div className="flex h-2.5 rounded-full overflow-hidden ring-1 ring-border bg-muted">
          {hasData &&
            funnelStages.map((s) => {
              const pct = total > 0 ? (s.value / total) * 100 : 0;
              if (pct === 0) return null;
              return (
                <div
                  key={s.key}
                  className={s.swatch}
                  style={{ width: `${pct}%` }}
                  title={`${s.label}: ${s.value}`}
                />
              );
            })}
        </div>
        <div className="text-[10px] text-muted-foreground flex justify-between font-mono">
          <span>0</span>
          <span>{hasData ? nf.format(total) : dash}</span>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-border rounded-md overflow-hidden ring-1 ring-border">
        {funnelStages.map((s) => {
          const pct = total > 0 ? Math.round((s.value / total) * 100) : 0;
          return (
            <div key={s.key} className="bg-card p-3 flex flex-col gap-1.5 min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
                <span className={`size-2 rounded-sm ${s.swatch}`} />
                <span className="truncate">{s.label}</span>
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-xl font-semibold tabular-nums tracking-tight">
                  {hasData ? nf.format(s.value) : dash}
                </span>
                {hasData && (
                  <span className="text-[10px] text-muted-foreground font-mono">{pct}%</span>
                )}
              </div>
              {hasData ? (
                <TrendChip delta={s.delta} compact />
              ) : (
                <span className="text-[10px] text-muted-foreground">Awaiting leads</span>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function PerformanceCard({
  wonValue,
  wonDelta,
  spend,
  hasSpend,
  hasLeads,
  adsConnected,
}: {
  wonValue: number;
  wonDelta: number;
  spend: number;
  hasSpend: boolean;
  hasLeads: boolean;
  adsConnected: boolean;
}) {
  const hasRoi = hasSpend && spend > 0;
  const roi = hasRoi ? wonValue / spend : 0;
  const netProfit = wonValue - spend;
  const spendPct = hasRoi && wonValue > 0 ? Math.min(100, (spend / wonValue) * 100) : 0;
  const dash = "—";

  const emptyMessage = !adsConnected
    ? "Connect Google Ads and start a campaign to track ROI"
    : !hasLeads
      ? "Awaiting leads to compute return"
      : "Spend data will appear once your campaigns run";

  return (
    <section className="lg:col-span-2 rounded-xl bg-card shadow-xs ring-1 ring-border p-5 flex flex-col gap-5">
      <header className="flex items-start justify-between gap-2">
        <div className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
          Performance
        </div>
        {hasRoi && (
          <span className="inline-flex items-center gap-1 rounded-full bg-success/10 text-success px-2 py-0.5 text-[10px] font-semibold">
            <ArrowUpRight className="size-3" strokeWidth={2.5} />
            {fmtDelta(wonDelta)}
          </span>
        )}
      </header>

      <div>
        <div className="text-[10px] font-mono uppercase tracking-widest text-muted-foreground">
          Return on investment
        </div>
        <div className="flex items-baseline gap-1.5 mt-1">
          <span className="text-5xl font-semibold tracking-tight tabular-nums">
            {hasRoi ? roi.toFixed(2) : dash}
          </span>
          {hasRoi && <span className="text-2xl font-light text-muted-foreground">×</span>}
        </div>
        <div className="text-xs text-muted-foreground mt-1.5">
          {hasRoi ? (
            <>
              Net profit{" "}
              <span className="text-foreground font-medium tabular-nums">
                {cf.format(netProfit)}
              </span>
            </>
          ) : (
            emptyMessage
          )}
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex h-1.5 rounded-full overflow-hidden bg-muted ring-1 ring-border">
          {hasRoi && (
            <>
              <div className="bg-destructive/80" style={{ width: `${spendPct}%` }} />
              <div className="bg-success" style={{ width: `${100 - spendPct}%` }} />
            </>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3 pt-2">
          <div>
            <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-widest text-muted-foreground">
              <span className="size-2 rounded-sm bg-destructive/80" /> Spend
            </div>
            <div className="text-base font-semibold tabular-nums mt-0.5">
              {hasSpend ? cf.format(spend) : dash}
            </div>
            <span className="text-[10px] text-muted-foreground">
              {hasSpend ? "Ad platform spend" : "Connect ads to track spend"}
            </span>
          </div>
          <div>
            <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-widest text-muted-foreground">
              <span className="size-2 rounded-sm bg-success" /> Won Value
            </div>
            <div className="text-base font-semibold tabular-nums mt-0.5">
              {hasLeads && wonValue > 0 ? cf.format(wonValue) : dash}
            </div>
            {hasLeads && wonValue > 0 ? (
              <TrendChip delta={wonDelta} compact />
            ) : (
              <span className="text-[10px] text-muted-foreground">Awaiting won deals</span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function Chart({
  data,
  range,
}: {
  data: { won: number; conv: number }[];
  range: DashboardRange;
}) {
  const max = Math.max(1, ...data.map((d) => Math.max(d.won, d.conv)));
  const label = range === 7 ? "D" : "W";
  const step = range === 90 ? 3 : range === 30 ? 2 : 1;
  return (
    <div className="flex items-end gap-1.5 h-48">
      {data.map((d, i) => (
        <div key={i} className="flex-1 flex flex-col items-center gap-1">
          <div className="w-full flex items-end gap-0.5 h-full">
            <div
              className="flex-1 bg-foreground rounded-sm"
              style={{ height: `${(d.won / max) * 100}%` }}
            />
            <div
              className="flex-1 bg-brand-accent/80 rounded-sm"
              style={{ height: `${(d.conv / max) * 100}%` }}
            />
          </div>
          {i % step === 0 && (
            <span className="text-[9px] font-mono text-muted-foreground">
              {label}
              {i + 1}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
