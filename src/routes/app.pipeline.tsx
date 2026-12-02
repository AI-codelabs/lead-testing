import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Calendar } from "@/components/ui/calendar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { PageHeader } from "@/components/leadlogr/page-header";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Clock,
  Download,
  Filter,
  Loader2,
  Lock,
  Palette,
  Copy,
  Plus,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { LeadDialog } from "@/components/leadlogr/lead-dialog";
import { LostReasonDialog } from "@/components/leadlogr/lost-reason-dialog";
import { WonValueDialog } from "@/components/leadlogr/won-value-dialog";
import {
  CUSTOM_STAGE_INSERT_BEFORE,
  DEFAULT_STAGES,
  LABEL_STYLES,
  PALETTES,
  PALETTE_ORDER,
  addHistory,
  daysUntilExpiry,
  expiryUrgency,
  type Lead,
  type LeadLabel,
  type Palette as PaletteDef,
  type PaletteKey,
  type StageDef,
} from "@/components/leadlogr/lead-types";
import { LabelPicker } from "@/components/leadlogr/label-picker";

import { downloadCsv, timestamp, toCsv } from "@/lib/csv";
import { useAccess, useAccount } from "@/lib/account-context";
import { FormRulesDialog } from "@/components/leadlogr/form-rules-dialog";
import { DuplicatesDialog } from "@/components/leadlogr/duplicates-dialog";
import { listDuplicateLeads } from "@/lib/duplicates.functions";
import { DATE_RANGES, exactTimestamp, onCalendarDay, relativeTime, withinRange } from "@/lib/lead-dates";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useLiveLeads } from "@/hooks/use-live-leads";
import { setLeadStage, updateLead } from "@/lib/leads.functions";
import { toast } from "sonner";

/** How many leads a column shows before the rest live in the stage dialog. */
const STAGE_PREVIEW = 5;

export const Route = createFileRoute("/app/pipeline")({
  staticData: { width: "full" },
  head: () => ({ meta: [{ title: "Lead Pipeline — Leadlogr" }] }),
  ssr: false,
  component: PipelinePage,
});

function PipelinePage() {
  const access = useAccess();
  const { activeWorkspace } = useAccount();
  const organizationId = activeWorkspace.key;
  const { leads: liveLeads, loading: leadsLoading } = useLiveLeads(organizationId);
  const updateLeadFn = useServerFn(updateLead);
  const [seedLeads, setLeads] = useState<Lead[]>([]);
  const [formsOpen, setFormsOpen] = useState(false);
  const [dupesOpen, setDupesOpen] = useState(false);

  /**
   * Double-counting is invisible from the board — two cards with the same name
   * read as two people having a busy morning — and it distorts the only
   * numbers this product reports. So the pipeline checks on arrival and says
   * so, instead of waiting for somebody to notice.
   */
  const listDupes = useServerFn(listDuplicateLeads);
  const { data: duplicates } = useQuery({
    queryKey: ["duplicate-leads", organizationId],
    queryFn: () => listDupes({ data: { organizationId } }),
    enabled: !!organizationId,
  });
  const duplicateCount = duplicates?.length ?? 0;
  // Optimistic stage overrides for live (DB-backed) leads so UI updates
  // immediately on drop while the server write + next poll catch up.
  const [liveStageOverride, setLiveStageOverride] = useState<Record<string, string>>({});
  const [labelOverride, setLabelOverride] = useState<Record<string, LeadLabel>>({});
  // Merge locally-created leads with tracker-captured leads for this workspace only.
  const allLeads = useMemo(() => {
    const liveIds = new Set(liveLeads.map((l) => l.id));
    return [
      ...liveLeads.map((l) => ({
        ...l,
        ...(liveStageOverride[l.id] ? { stage: liveStageOverride[l.id] } : {}),
        ...(labelOverride[l.id] ? { label: labelOverride[l.id] } : {}),
      })),
      ...seedLeads.filter((l) => !liveIds.has(l.id)),
    ];
  }, [liveLeads, seedLeads, liveStageOverride, labelOverride]);

  // Empty set means "do not restrict", so a workspace that has never thought
  // about filtering sees everything, which is what it saw before.
  const [range, setRange] = useState<number | null>(null);
  const [day, setDay] = useState<Date | undefined>();
  const [fPage, setFPage] = useState<Set<string>>(new Set());
  const [fChannel, setFChannel] = useState<Set<string>>(new Set());
  const activeFilters = (range !== null ? 1 : 0) + (day ? 1 : 0) + fPage.size + fChannel.size;
  const clearFilters = () => {
    setRange(null);
    setDay(undefined);
    setFPage(new Set());
    setFChannel(new Set());
  };

  // Options come from the leads in hand rather than a fixed list: pages differ
  // per site, and offering one nobody has a lead from is a filter that can
  // only ever return nothing.
  const filterOptions = useMemo(() => {
    const pages = new Map<string, number>();
    const channels = new Map<string, number>();
    for (const l of allLeads) {
      const p = l.pagePath || "—";
      pages.set(p, (pages.get(p) ?? 0) + 1);
      const c = l.source || "Direct";
      channels.set(c, (channels.get(c) ?? 0) + 1);
    }
    const sorted = (m: Map<string, number>) =>
      [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return { pages: sorted(pages), channels: sorted(channels) };
  }, [allLeads]);

  const leads = useMemo(() => {
    let list = allLeads;
    if (day) list = list.filter((l) => onCalendarDay(l.createdAt, day));
    else if (range !== null) list = list.filter((l) => withinRange(l.createdAt, range));
    if (fPage.size) list = list.filter((l) => fPage.has(l.pagePath || "—"));
    if (fChannel.size) list = list.filter((l) => fChannel.has(l.source || "Direct"));
    return list;
  }, [allLeads, range, day, fPage, fChannel]);
  const [stages, setStages] = useState<StageDef[]>(DEFAULT_STAGES);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Lead | null>(null);
  const [mode, setMode] = useState<"create" | "edit">("create");
  const [newStageName, setNewStageName] = useState("");
  const [addingStage, setAddingStage] = useState(false);
  const [pickerOpenFor, setPickerOpenFor] = useState<string | null>(null);
  const [pendingWon, setPendingWon] = useState<{ leadId: string; fromStage: string } | null>(null);
  const [pendingLost, setPendingLost] = useState<{ leadId: string; fromStage: string } | null>(
    null,
  );
  const [openStage, setOpenStage] = useState<string | null>(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const stageNames = useMemo(() => stages.map((s) => s.name), [stages]);

  const grouped = useMemo(() => {
    const map: Record<string, Lead[]> = {};
    for (const s of stages) map[s.name] = [];
    for (const l of leads) {
      if (map[l.stage]) map[l.stage].push(l);
      else (map[stages[0].name] ??= []).push({ ...l, stage: stages[0].name });
    }
    return map;
  }, [leads, stages]);

  const activeLead = activeId ? (leads.find((l) => l.id === activeId) ?? null) : null;

  const applyStageChange = (leadId: string, targetStage: string, extra?: Partial<Lead>) => {
    const isLive = liveLeads.some((l) => l.id === leadId);
    if (isLive) {
      // Optimistic UI
      setLiveStageOverride((prev) => ({ ...prev, [leadId]: targetStage }));
      setLeadStage({
        data: {
          leadId,
          stage: targetStage,
          wonValue: typeof extra?.value === "number" ? extra.value : undefined,
          lostReason: typeof extra?.lossReason === "string" ? extra.lossReason : undefined,
        },
      })
        .then(() => {
          toast.success(`Moved to ${targetStage}`);
        })
        .catch((err) => {
          console.error("[pipeline] setLeadStage failed", err);
          setLiveStageOverride((prev) => {
            const next = { ...prev };
            delete next[leadId];
            return next;
          });
          toast.error("Couldn't update stage. Please try again.");
        });
      return;
    }
    setLeads((prev) =>
      prev.map((l) => {
        if (l.id !== leadId) return l;
        const fromStage = l.stage;
        const now = new Date().toISOString();
        let next: Lead = { ...l, ...extra, stage: targetStage, updatedAt: now };
        next = addHistory(next, {
          kind:
            targetStage === "Qualified"
              ? "qualified"
              : targetStage === "Won"
                ? "won"
                : targetStage === "Lost"
                  ? "lost"
                  : fromStage === "Lost" || fromStage === "Disqualified"
                    ? "reopened"
                    : "stage_changed",
          message:
            targetStage === "Won" && typeof extra?.value === "number"
              ? `Moved ${fromStage} → Won · €${extra.value!.toLocaleString()} synced to ad platforms`
              : targetStage === "Lost" && extra?.lossReason
                ? `Moved ${fromStage} → Lost · ${extra.lossReason}`
                : targetStage === "Qualified"
                  ? `Qualified · synced to ad platforms`
                  : `Moved ${fromStage} → ${targetStage}`,
        });
        if (targetStage === "Qualified" && !next.qualifiedAt) {
          next = { ...next, qualifiedAt: now, qualification: "Qualified" };
        }
        if (targetStage === "Won") {
          next = { ...next, qualification: "Customer" };
        }
        return next;
      }),
    );
    toast.success(`Moved to ${targetStage}`);
  };

  const handleDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id));
  const handleDragEnd = (e: DragEndEvent) => {
    setActiveId(null);
    const over = e.over;
    if (!over) return;
    const targetStage = String(over.id);
    if (!stageNames.includes(targetStage)) return;
    const leadId = String(e.active.id);
    const lead = leads.find((l) => l.id === leadId);
    if (!lead || lead.stage === targetStage) return;

    // Lifecycle rules
    // Qualified is one-way — block regression to New.
    if (lead.qualifiedAt && targetStage === "New") {
      return;
    }
    // Won requires a revenue value.
    if (targetStage === "Won") {
      if (lead.value > 0) {
        applyStageChange(leadId, targetStage);
      } else {
        setPendingWon({ leadId, fromStage: lead.stage });
      }
      return;
    }
    // Lost prompts for a reason.
    if (targetStage === "Lost") {
      setPendingLost({ leadId, fromStage: lead.stage });
      return;
    }
    applyStageChange(leadId, targetStage);
  };

  const openCreate = () => {
    setEditing(null);
    setMode("create");
    setDialogOpen(true);
  };
  const openEdit = (lead: Lead) => {
    setEditing(lead);
    setMode("edit");
    setDialogOpen(true);
  };

  const applyLabel = (leadId: string, label: LeadLabel) => {
    const isLive = liveLeads.some((l) => l.id === leadId);
    if (!isLive) {
      setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, label } : l)));
      return;
    }
    setLabelOverride((prev) => ({ ...prev, [leadId]: label }));
    updateLeadFn({ data: { leadId, label } })
      .then(() => toast.success(label === "No label" ? "Label cleared" : `Labeled ${label}`))
      .catch((err) => {
        console.error("[pipeline] updateLead label failed", err);
        setLabelOverride((prev) => {
          const next = { ...prev };
          delete next[leadId];
          return next;
        });
        toast.error("Couldn't update the label. Please try again.");
      });
  };

  const handleSave = (lead: Lead) => {
    const isLive = liveLeads.some((l) => l.id === lead.id);
    if (isLive) {
      setLabelOverride((prev) => ({ ...prev, [lead.id]: lead.label }));
      updateLeadFn({
        data: {
          leadId: lead.id,
          name: lead.name,
          email: lead.email,
          phone: lead.phone,
          company: lead.company ?? "",
          description: lead.description,
          notes: lead.notes,
          priority: lead.priority,
          label: lead.label,
          tags: lead.tags,
          value: lead.value,
        },
      }).catch((err) => {
        console.error("[pipeline] updateLead failed", err);
        toast.error("Couldn't save that change.");
      });
      return;
    }
    setLeads((prev) => {
      const exists = prev.find((l) => l.id === lead.id);
      if (!exists) return [lead, ...prev];
      const changes: string[] = [];
      if (exists.value !== lead.value) changes.push(`value €${exists.value} → €${lead.value}`);
      if (exists.label !== lead.label) changes.push(`label ${exists.label} → ${lead.label}`);
      const note = changes.length ? changes.join(", ") : "Lead details updated";
      const kind =
        exists.value !== lead.value
          ? "value_changed"
          : exists.label !== lead.label
            ? "label_changed"
            : "edited";
      const withHistory = addHistory(lead, { kind, message: note });
      return prev.map((l) => (l.id === lead.id ? withHistory : l));
    });
  };

  const pickNextPalette = (): PaletteKey => {
    const used = new Set(stages.map((s) => s.palette));
    return PALETTE_ORDER.find((k) => !used.has(k)) ?? "slate";
  };

  const handleAddStage = () => {
    const name = newStageName.trim();
    if (!name) return;
    if (stages.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      setNewStageName("");
      return;
    }
    const id = name.toLowerCase().replace(/\s+/g, "-");
    setStages((prev) => {
      const insertIdx = prev.findIndex((s) => s.name === CUSTOM_STAGE_INSERT_BEFORE);
      const next: StageDef = { id, name, locked: false, palette: pickNextPalette() };
      if (insertIdx === -1) return [...prev, next];
      return [...prev.slice(0, insertIdx), next, ...prev.slice(insertIdx)];
    });
    setNewStageName("");
    setAddingStage(false);
  };

  const handleRemoveStage = (stage: StageDef) => {
    if (stage.locked) return;
    const fallback = stages.find((s) => s.name !== stage.name)?.name ?? "New";
    setStages((prev) => prev.filter((s) => s.id !== stage.id));
    setLeads((prev) => prev.map((l) => (l.stage === stage.name ? { ...l, stage: fallback } : l)));
  };

  const handleRecolor = (stageId: string, palette: PaletteKey) => {
    setStages((prev) => prev.map((s) => (s.id === stageId ? { ...s, palette } : s)));
    setPickerOpenFor(null);
  };

  const handleMove = (stageId: string, dir: -1 | 1) => {
    setStages((prev) => {
      const idx = prev.findIndex((s) => s.id === stageId);
      if (idx === -1) return prev;
      const stage = prev[idx];
      if (stage.locked) return prev;
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      // Don't allow swapping with a locked stage — keeps fixed stages anchored.
      if (prev[target].locked) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const handleExport = () => {
    const rows = leads.map((l) => ({
      id: l.id,
      name: l.name,
      email: l.email,
      phone: l.phone,
      company: l.company ?? "",
      description: l.description,
      stage: l.stage,
      lead_status: l.qualification,
      priority: l.priority,
      qualification: l.qualification,
      source: l.source,
      campaign_name: l.campaignName,
      ad_group: l.adGroup,
      keyword: l.keyword,
      search_term: l.searchTerm,
      utm_source: l.utmSource,
      utm_medium: l.utmMedium,
      utm_campaign: l.utmCampaign,
      gclid: l.gclid,
      fbclid: l.fbclid,
      linkedin_tracking_id: l.liTrackingId,
      msclkid: l.msclkid,
      fbp: l.fbp,
      ga_client_id: l.gaClientId,
      ga_session_id: l.gaSessionId,
      website_url: l.websiteUrl,
      landing_page_url: l.landingPageUrl,
      page_path: l.pagePath,
      referrer_url: l.referrerUrl,
      tags: l.tags,
      notes: l.notes,
      lead_value: l.value,
      currency: l.currency,
      created_at: l.createdAt,
      updated_at: l.updatedAt,
    }));
    downloadCsv(`leadlogr-pipeline-${timestamp()}.csv`, toCsv(rows));
  };

  // Rendered after every hook has run, not before.
  //
  // This used to return early, which put every hook below it behind a
  // condition: React would see a different number of hooks if a user's
  // access changed while the page was open, and throw. Stable per session,
  // so it never fired — but an agency having its level raised from
  // metrics_only to full is exactly the case that would have.
  if (access.metricsOnly) {
    return (
      <>
        <PageHeader
          eyebrow="Sales"
          title="Lead Pipeline"
          description="Pipeline details are hidden by the client."
        />
        <div className="rounded-xl bg-card shadow-xs ring-1 ring-border p-10 text-center">
          <Lock className="size-6 text-muted-foreground mx-auto mb-3" />
          <h3 className="font-semibold">Restricted by client</h3>
          <p className="text-sm text-muted-foreground mt-1.5 max-w-md mx-auto">
            This client has granted read-only metrics access. The pipeline board isn't visible.
          </p>
        </div>
      </>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="Sales"
        title="Pipeline"
        description="Drag a lead between stages. Qualified and Won send conversion signals to Google Ads and Meta. System stages stay fixed so uploads stay mapped."
        actions={
          <div className="flex items-center gap-2">
            <Popover>
              <PopoverTrigger asChild>
                <button
                  className={`text-sm font-medium px-3 py-2 rounded-md ring-1 shadow-sm flex items-center gap-1.5 transition-colors ${
                    activeFilters > 0
                      ? "bg-foreground text-background ring-foreground"
                      : "bg-card text-foreground ring-border hover:bg-muted"
                  }`}
                >
                  <Filter className="size-3.5" />
                  Filter
                  {activeFilters > 0 && (
                    <span className="ml-0.5 rounded-full bg-background/20 px-1.5 text-xs font-semibold">
                      {activeFilters}
                    </span>
                  )}
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80 p-0">
                <div className="flex items-center justify-between border-b border-border px-3 py-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Filter
                  </span>
                  <button
                    onClick={clearFilters}
                    disabled={activeFilters === 0}
                    className="text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    Clear all
                  </button>
                </div>
                <div className="max-h-[32rem] overflow-y-auto">
                  <div className="border-b border-border px-3 py-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">
                      Received
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {DATE_RANGES.map((r) => (
                        <button
                          key={r.label}
                          onClick={() => {
                            setRange(r.days);
                            setDay(undefined);
                          }}
                          className={`text-xs px-2 py-1 rounded transition-colors ${
                            range === r.days && !day
                              ? "bg-foreground text-background"
                              : "bg-muted text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {r.label}
                        </button>
                      ))}
                    </div>
                    <div className="mt-2 -mx-1">
                      <Calendar
                        mode="single"
                        selected={day}
                        onSelect={(next) => {
                          setDay(next);
                          if (next) setRange(null);
                        }}
                      />
                    </div>
                    {day && (
                      <p className="text-xs text-muted-foreground pb-1">
                        Showing leads received on{" "}
                        {day.toLocaleDateString(undefined, {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                      </p>
                    )}
                  </div>
                  <CountedGroup
                    title="Channel"
                    options={filterOptions.channels}
                    selected={fChannel}
                    onToggle={(v) =>
                      setFChannel((prev) => {
                        const next = new Set(prev);
                        if (next.has(v)) next.delete(v);
                        else next.add(v);
                        return next;
                      })
                    }
                  />
                  <CountedGroup
                    title="Page"
                    options={filterOptions.pages}
                    selected={fPage}
                    onToggle={(v) =>
                      setFPage((prev) => {
                        const next = new Set(prev);
                        if (next.has(v)) next.delete(v);
                        else next.add(v);
                        return next;
                      })
                    }
                  />
                </div>
              </PopoverContent>
            </Popover>
            {duplicateCount > 0 && (
              <button
                onClick={() => setDupesOpen(true)}
                className="text-sm font-medium px-3 py-2 rounded-md bg-stage-amber-soft text-stage-amber-ink ring-1 ring-stage-amber-line shadow-sm flex items-center gap-1.5 hover:brightness-95 transition-all"
              >
                <Copy className="size-3.5" />
                {duplicateCount} duplicated {duplicateCount === 1 ? "enquiry" : "enquiries"}
              </button>
            )}
            <button
              onClick={() => setFormsOpen(true)}
              className="text-sm font-medium px-3 py-2 rounded-md bg-card text-foreground ring-1 ring-border shadow-sm flex items-center gap-1.5 hover:bg-muted transition-colors"
            >
              <SlidersHorizontal className="size-3.5" />
              Forms
            </button>
            <button
              onClick={handleExport}
              className="text-sm font-medium px-3 py-2 rounded-md bg-card text-foreground ring-1 ring-border shadow-sm flex items-center gap-1.5 hover:bg-muted transition-colors"
            >
              <Download className="size-3.5" />
              Export CSV
            </button>
            <button
              onClick={openCreate}
              className="text-sm font-medium px-3 py-2 rounded-md bg-primary text-primary-foreground ring-1 ring-primary shadow-sm flex items-center gap-1.5 hover:bg-primary/90 transition-colors"
            >
              <Plus className="size-3.5" />
              Add lead
            </button>
          </div>
        }
      />

      {(!organizationId || leadsLoading) && leads.length === 0 ? (
        <div className="rounded-xl bg-card ring-1 ring-border p-10 text-center">
          <Loader2 className="size-6 text-muted-foreground mx-auto mb-3 animate-spin" />
          <h3 className="font-semibold">Loading leads</h3>
          <p className="text-sm text-muted-foreground mt-1.5">
            Fetching this workspace’s pipeline. The board appears as soon as the leads are in.
          </p>
        </div>
      ) : (
      <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {stages.map((stage, idx) => {
            const prev = stages[idx - 1];
            const next = stages[idx + 1];
            return (
              <Column
                key={stage.id}
                stage={stage}
                palette={PALETTES[stage.palette]}
                leads={grouped[stage.name] ?? []}
                onOpen={() => setOpenStage(stage.name)}
                onLabel={applyLabel}
                onCardClick={openEdit}
                onRemove={() => handleRemoveStage(stage)}
                onRecolor={(p) => handleRecolor(stage.id, p)}
                onMoveLeft={
                  prev && !prev.locked && !stage.locked ? () => handleMove(stage.id, -1) : undefined
                }
                onMoveRight={
                  next && !next.locked && !stage.locked ? () => handleMove(stage.id, 1) : undefined
                }
                pickerOpen={pickerOpenFor === stage.id}
                onTogglePicker={() =>
                  setPickerOpenFor((cur) => (cur === stage.id ? null : stage.id))
                }
              />
            );
          })}
        </div>

        <div className="mt-5 bg-muted/20 ring-1 ring-dashed ring-border rounded-xl p-4 flex flex-col">
          <div className="flex items-center justify-between px-1 pb-3">
            <span className="text-[10px] font-semibold tracking-widest uppercase text-muted-foreground">
              Custom stage
            </span>
          </div>
          {addingStage ? (
            <div className="space-y-2 max-w-sm">
              <input
                autoFocus
                value={newStageName}
                onChange={(e) => setNewStageName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleAddStage();
                  if (e.key === "Escape") {
                    setAddingStage(false);
                    setNewStageName("");
                  }
                }}
                placeholder="Stage name…"
                className="w-full bg-card ring-1 ring-border rounded-md text-sm px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <div className="flex gap-1.5">
                <button
                  onClick={handleAddStage}
                  className="flex-1 text-xs font-medium px-2 py-1.5 rounded-md bg-primary text-primary-foreground"
                >
                  Add stage
                </button>
                <button
                  onClick={() => {
                    setAddingStage(false);
                    setNewStageName("");
                  }}
                  className="text-xs font-medium px-2 py-1.5 rounded-md ring-1 ring-border text-muted-foreground"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={() => setAddingStage(true)}
              className="flex items-center justify-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted/40 rounded-md transition-colors min-h-[80px] max-w-sm"
            >
              <Plus className="size-3.5" />
              Add custom stage
            </button>
          )}
        </div>

        <DragOverlay>{activeLead ? <LeadCard lead={activeLead} dragging /> : null}</DragOverlay>
      </DndContext>
      )}

      <StageLeadsDialog
        stageName={openStage}
        leads={openStage ? (grouped[openStage] ?? []) : []}
        palette={PALETTES[stages.find((s) => s.name === openStage)?.palette ?? "slate"]}
        onOpenChange={(open) => !open && setOpenStage(null)}
        onOpenLead={openEdit}
      />

      <LeadDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        lead={editing}
        mode={mode}
        onSave={handleSave}
        stages={stageNames}
      />

      <WonValueDialog
        open={!!pendingWon}
        onOpenChange={(o) => !o && setPendingWon(null)}
        leadName={pendingWon ? (leads.find((l) => l.id === pendingWon.leadId)?.name ?? "") : ""}
        currency={
          (pendingWon ? leads.find((l) => l.id === pendingWon.leadId)?.currency : "EUR") || "EUR"
        }
        initialValue={pendingWon ? (leads.find((l) => l.id === pendingWon.leadId)?.value ?? 0) : 0}
        onConfirm={(value) => {
          if (pendingWon) applyStageChange(pendingWon.leadId, "Won", { value });
          setPendingWon(null);
        }}
        onCancel={() => setPendingWon(null)}
      />

      <LostReasonDialog
        open={!!pendingLost}
        onOpenChange={(o) => !o && setPendingLost(null)}
        leadName={pendingLost ? (leads.find((l) => l.id === pendingLost.leadId)?.name ?? "") : ""}
        onConfirm={(reason, note) => {
          if (pendingLost) {
            applyStageChange(pendingLost.leadId, "Lost", {
              lossReason: note ? `${reason} — ${note}` : reason,
            });
          }
          setPendingLost(null);
        }}
        onCancel={() => setPendingLost(null)}
      />
      <FormRulesDialog
        open={formsOpen}
        onOpenChange={setFormsOpen}
        organizationId={organizationId}
      />
      <DuplicatesDialog
        open={dupesOpen}
        onOpenChange={setDupesOpen}
        organizationId={organizationId}
      />
    </>
  );
}

function StageLeadsDialog({
  stageName,
  leads,
  palette,
  onOpenChange,
  onOpenLead,
}: {
  stageName: string | null;
  leads: Lead[];
  palette: PaletteDef;
  onOpenChange: (open: boolean) => void;
  onOpenLead: (lead: Lead) => void;
}) {
  return (
    <Dialog open={stageName !== null} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(85vh,40rem)] w-full max-w-xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-border px-5 pb-4 pt-5 pr-12">
          <div className="flex items-center gap-2.5">
            <span className={`size-2.5 shrink-0 rounded-full ${palette.dot}`} />
            <DialogTitle className="text-base">{stageName}</DialogTitle>
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
              {leads.length}
            </span>
          </div>
          <DialogDescription className="pt-1">
            {leads.length === 1 ? "1 lead" : `${leads.length} leads`} in this stage. Select one to
            open it.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {leads.length === 0 ? (
            <p className="px-5 py-12 text-center text-sm text-muted-foreground">
              No leads in this stage.
            </p>
          ) : (
            <ul>
              {leads.map((lead) => (
                <li key={lead.id} className="border-b border-border last:border-0">
                  <button
                    type="button"
                    onClick={() => onOpenLead(lead)}
                    className="flex w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-3">
                        <span className="truncate text-sm font-medium">
                          {lead.name || "Untitled"}
                        </span>
                        <time
                          dateTime={lead.createdAt}
                          title={exactTimestamp(lead.createdAt)}
                          className="shrink-0 text-[11px] text-muted-foreground"
                        >
                          {relativeTime(lead.createdAt)}
                        </time>
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <span className="max-w-full truncate">{lead.company || lead.email || "—"}</span>
                        <span className="shrink-0 text-border" aria-hidden>
                          ·
                        </span>
                        <span className="shrink-0">{lead.source}</span>
                        {lead.value > 0 && (
                          <>
                            <span className="shrink-0 text-border" aria-hidden>
                              ·
                            </span>
                            <span className="shrink-0 font-mono">
                              €{lead.value.toLocaleString()}
                            </span>
                          </>
                        )}
                        {lead.label !== "No label" && (
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ring-1 ${LABEL_STYLES[lead.label]}`}
                          >
                            {lead.label}
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Column({
  stage,
  palette,
  leads,
  onOpen,
  onLabel,
  onCardClick,
  onRemove,
  onRecolor,
  onMoveLeft,
  onMoveRight,
  pickerOpen,
  onTogglePicker,
}: {
  stage: StageDef;
  palette: PaletteDef;
  leads: Lead[];
  onOpen: () => void;
  onLabel: (id: string, label: LeadLabel) => void;
  onCardClick: (l: Lead) => void;
  onRemove: () => void;
  onRecolor: (p: PaletteKey) => void;
  onMoveLeft?: () => void;
  onMoveRight?: () => void;
  pickerOpen: boolean;
  onTogglePicker: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.name });
  return (
    <div
      ref={setNodeRef}
      className={`${palette.soft} ring-1 ${palette.line} rounded-xl p-4 transition-all min-h-[240px] ${
        isOver ? "ring-2 ring-foreground/30 scale-[1.005]" : ""
      }`}
    >
      <div
        className={`relative flex items-center justify-between px-2 py-2 mb-3 rounded-md bg-card/60 ring-1 ${palette.line} gap-2`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onTogglePicker}
            title="Change color"
            className={`size-3 rounded-full shrink-0 ${palette.dot} ring-1 ring-foreground/10 hover:ring-foreground/40 transition`}
          />
          <button
            type="button"
            onClick={onOpen}
            className={`text-[10px] font-semibold tracking-widest uppercase truncate ${palette.ink} hover:underline`}
          >
            {stage.name}
          </button>
          {stage.locked && (
            <span title="System stage — fixed position, used for ad platform conversion sync">
              <Lock className={`size-3 shrink-0 ${palette.ink} opacity-60`} />
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {!stage.locked && (
            <>
              <button
                onClick={onMoveLeft}
                disabled={!onMoveLeft}
                title="Move left"
                className="text-muted-foreground/60 hover:text-foreground transition-colors disabled:opacity-30 disabled:hover:text-muted-foreground/60"
              >
                <ArrowLeft className="size-3" />
              </button>
              <button
                onClick={onMoveRight}
                disabled={!onMoveRight}
                title="Move right"
                className="text-muted-foreground/60 hover:text-foreground transition-colors disabled:opacity-30 disabled:hover:text-muted-foreground/60"
              >
                <ArrowRight className="size-3" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onOpen}
            title="Show every lead in this stage"
            className={`text-[10px] font-mono px-1.5 py-0.5 rounded bg-background/60 ${palette.ink} hover:ring-1 hover:ring-foreground/20`}
          >
            {leads.length}
          </button>
          {!stage.locked && (
            <button
              onClick={onRemove}
              title="Remove stage"
              className="text-muted-foreground/60 hover:text-destructive transition-colors"
            >
              <X className="size-3" />
            </button>
          )}
        </div>

        {pickerOpen && (
          <ColorPicker active={stage.palette} onPick={onRecolor} onClose={onTogglePicker} />
        )}
      </div>

      <div className="space-y-2">
        {leads.slice(0, STAGE_PREVIEW).map((l) => (
          <DraggableCard
            key={l.id}
            lead={l}
            onClick={() => onCardClick(l)}
            onLabel={onLabel}
          />
        ))}
        {leads.length > STAGE_PREVIEW && (
          <button
            type="button"
            onClick={onOpen}
            className="w-full text-xs font-medium py-2 rounded-md bg-card/70 ring-1 ring-border text-muted-foreground hover:text-foreground hover:bg-card transition-colors"
          >
            View all {leads.length}
          </button>
        )}
      </div>
    </div>
  );
}

function ColorPicker({
  active,
  onPick,
  onClose,
}: {
  active: PaletteKey;
  onPick: (p: PaletteKey) => void;
  onClose: () => void;
}) {
  return (
    <>
      {/* click-outside */}
      <button
        type="button"
        aria-label="Close color picker"
        onClick={onClose}
        className="fixed inset-0 z-40 cursor-default"
      />
      <div className="absolute top-full left-0 mt-1 z-50 bg-popover text-popover-foreground rounded-md ring-1 ring-border shadow-lg p-2 w-44">
        <div className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground px-1 pb-1.5 flex items-center gap-1.5">
          <Palette className="size-3" />
          Stage color
        </div>
        <div className="grid grid-cols-5 gap-1.5">
          {PALETTE_ORDER.map((key) => {
            const p = PALETTES[key];
            const isActive = key === active;
            return (
              <button
                key={key}
                type="button"
                onClick={() => onPick(key)}
                title={p.label}
                className={`relative size-7 rounded-md ${p.dot} ring-1 ring-foreground/10 hover:scale-110 transition`}
              >
                {isActive && <Check className="absolute inset-0 m-auto size-3.5 text-foreground" />}
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}

function DraggableCard({
  lead,
  onClick,
  onLabel,
}: {
  lead: Lead;
  onClick: () => void;
  onLabel: (id: string, label: LeadLabel) => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: lead.id });
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onClick={onClick}
      className={isDragging ? "opacity-30" : ""}
    >
      <LeadCard lead={lead} onLabel={onLabel} />
    </div>
  );
}

/**
 * A filter group whose options carry their own counts.
 *
 * The count is the point: "/werken-bij-mkg/open-sollicitatie 35" tells you
 * where a pipeline's volume actually comes from before you have filtered
 * anything, which is the question that sends someone to this menu.
 */
function CountedGroup({
  title,
  options,
  selected,
  onToggle,
}: {
  title: string;
  options: Array<[string, number]>;
  selected: Set<string>;
  onToggle: (value: string) => void;
}) {
  if (options.length === 0) return null;
  return (
    <div className="border-b border-border last:border-0 px-3 py-2">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">
        {title}
      </div>
      <div className="space-y-0.5">
        {options.map(([value, count]) => (
          <label
            key={value}
            className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted cursor-pointer"
          >
            <input
              type="checkbox"
              checked={selected.has(value)}
              onChange={() => onToggle(value)}
              className="size-3.5 accent-foreground shrink-0"
            />
            <span className="truncate flex-1">{value}</span>
            <span className="text-xs text-muted-foreground shrink-0">{count}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

function LeadCard({
  lead,
  dragging,
  onLabel,
}: {
  lead: Lead;
  dragging?: boolean;
  onLabel?: (id: string, label: LeadLabel) => void;
}) {
  // Won/Lost leads have completed their lifecycle — don't show expiry urgency.
  const showUrgency =
    lead.stage !== "Won" && lead.stage !== "Lost" && lead.stage !== "Disqualified";
  const urgency = showUrgency ? expiryUrgency(lead.expiresAt) : "ok";
  const daysLeft = daysUntilExpiry(lead.expiresAt);
  return (
    <div
      className={`bg-card ring-1 ring-border rounded-md p-3 cursor-pointer hover:ring-foreground/20 transition-all ${
        dragging ? "shadow-lg rotate-1 ring-foreground/30" : ""
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm font-semibold truncate">{lead.name || "Untitled"}</span>
        {lead.value > 0 && (
          <span className="text-[10px] font-mono text-muted-foreground shrink-0">
            €{lead.value.toLocaleString()}
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground mt-1 truncate">
        {lead.company || lead.email || "—"}
      </p>
      <div className="flex items-center gap-1.5 mt-3 flex-wrap">
        {/* Relative while scanning; the exact stamp is one hover away, which
            is what you need when two leads look identical. */}
        <time
          dateTime={lead.createdAt}
          title={exactTimestamp(lead.createdAt)}
          className="text-[10px] font-medium px-1.5 py-0.5 rounded ring-1 ring-border text-muted-foreground"
        >
          {relativeTime(lead.createdAt)}
        </time>
        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded ring-1 ring-border text-muted-foreground">
          {lead.source}
        </span>
        {onLabel && <LabelPicker label={lead.label} onChange={(label) => onLabel(lead.id, label)} />}
        {lead.priority === "High" && (
          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded ring-1 ring-border text-muted-foreground">
            High priority
          </span>
        )}
        {lead.qualification === "Customer" && (
          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded ring-1 ring-border text-muted-foreground">
            Customer
          </span>
        )}
        {urgency === "expired" && (
          <span
            title="Lead expired — outside the 90-day conversion window"
            className="text-[10px] font-medium px-1.5 py-0.5 rounded ring-1 ring-destructive/40 bg-destructive/10 text-destructive inline-flex items-center gap-1"
          >
            <AlertTriangle className="size-3" />
            Expired
          </span>
        )}
        {urgency === "critical" && (
          <span
            title={`${daysLeft} day${daysLeft === 1 ? "" : "s"} left before this lead expires`}
            className="text-[10px] font-medium px-1.5 py-0.5 rounded ring-1 ring-destructive/40 bg-destructive/10 text-destructive inline-flex items-center gap-1 animate-pulse"
          >
            <Clock className="size-3" />
            {daysLeft}d left
          </span>
        )}
        {urgency === "warn" && (
          <span
            title={`${daysLeft} days left before this lead expires`}
            className="text-[10px] font-medium px-1.5 py-0.5 rounded ring-1 ring-stage-amber-line bg-stage-amber-soft text-stage-amber-ink inline-flex items-center gap-1"
          >
            <Clock className="size-3" />
            {daysLeft}d left
          </span>
        )}
      </div>
    </div>
  );
}
