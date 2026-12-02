import { useEffect, useMemo, useState } from "react";
import { listLeads } from "@/lib/leads.functions";
import type { Lead } from "@/components/leadlogr/lead-types";

const POLL_INTERVAL_MS = 5000;

export type LiveLeads = {
  leads: Lead[];
  /** True until the first fetch for this workspace settles. Later polls stay quiet. */
  loading: boolean;
};

/**
 * Leads for an organization, refreshed on an interval.
 *
 * Polling rather than a realtime subscription: lead rows carry contact details,
 * and a subscription would push them to every connected browser session. The
 * server function reads on a tenant-scoped connection, so the rows that come
 * back are already limited to organizations the caller belongs to.
 *
 * Row mapping now lives in lib/lead-mapping.ts and happens server-side, so this
 * hook no longer reshapes rows itself.
 */
export function useLiveLeads(organizationId: string | null | undefined): LiveLeads {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(Boolean(organizationId));

  const orgId = useMemo(() => organizationId ?? "", [organizationId]);

  useEffect(() => {
    if (!orgId) {
      setLeads([]);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    const load = async (first: boolean) => {
      try {
        const rows = await listLeads({ data: { organizationId: orgId } });
        if (!cancelled) setLeads(rows);
      } catch (err) {
        // A poll failing is not worth surfacing: the next tick retries, and
        // the previously loaded leads stay on screen.
        console.error("[useLiveLeads] refresh failed", err);
      } finally {
        if (!cancelled && first) setLoading(false);
      }
    };

    void load(true);
    const timer = setInterval(() => void load(false), POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [orgId]);

  return { leads, loading };
}
