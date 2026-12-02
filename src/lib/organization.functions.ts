import { createServerFn } from "@tanstack/react-start";
import { requireAuth, requireOrganization, resolveWorkspaceAccess } from "@/auth/middleware";

export type OrganizationContext = {
  organizationId: string;
  name: string;
  slug: string | null;
  accountType: "standard" | "agency";
  role: string;
  defaultCurrency: string;
  timezone: string;
};

/**
 * Organizations the signed-in user belongs to.
 *
 * Reads neon_auth directly rather than going back out to the Better Auth API,
 * so a page load costs one database round trip instead of a network hop.
 * Scoped to the caller by the membership join, not by a filter the caller
 * supplies.
 */
export const listMyOrganizations = createServerFn({ method: "GET" })
  .middleware([requireAuth])
  .handler(async ({ context }): Promise<OrganizationContext[]> => {
    return context.db.sql<OrganizationContext>(
      `SELECT o.id     AS "organizationId",
              o.name   AS name,
              o.slug   AS slug,
              COALESCE(s.account_type, 'standard') AS "accountType",
              o.my_role AS role,
              COALESCE(s.default_currency, 'EUR')  AS "defaultCurrency",
              COALESCE(s.timezone, 'Europe/Amsterdam') AS "timezone"
         FROM app.organizations o
    LEFT JOIN public.organization_settings s ON s.organization_id = o.id
        -- A workspace an agency built for a client is one the agency belongs to
        -- as an admin, which would otherwise list it under "Your workspaces"
        -- alongside the agency's own. It belongs under clients, reached by
        -- opening it from the clients overview.
        --
        -- Scoped to non-owners on purpose: someone who genuinely owns a
        -- workspace keeps it here even when an agency they also work for
        -- manages it.
        WHERE o.my_role = 'owner'
           OR NOT EXISTS (
                SELECT 1
                  FROM public.agency_clients ac
                 WHERE ac.client_org_id = o.id
                   AND app.is_member(ac.agency_org_id))
     ORDER BY o.created_at ASC`,
      [],
    );
  });

/**
 * Settings for one organization.
 *
 * `requireOrganization` proves membership inside the database before the row
 * is read, so an id from client input cannot reach another tenant's settings.
 */
export const getOrganization = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return data;
  })
  .handler(async ({ data, context }): Promise<OrganizationContext | null> => {
    const organizationId = await requireOrganization(context.db, data.organizationId);

    return context.db.one<OrganizationContext>(
      `SELECT o.id     AS "organizationId",
              o.name   AS name,
              o.slug   AS slug,
              COALESCE(s.account_type, 'standard') AS "accountType",
              o.my_role AS role,
              COALESCE(s.default_currency, 'EUR')  AS "defaultCurrency",
              COALESCE(s.timezone, 'Europe/Amsterdam') AS "timezone"
         FROM app.organizations o
    LEFT JOIN public.organization_settings s ON s.organization_id = o.id
        WHERE o.id = $1`,
      [organizationId],
    );
  });

/**
 * Creates the application-side settings row for a newly created organization.
 *
 * Better Auth creates the organization and the owner membership; this adds the
 * parts it does not know about, including the rotatable ingest key used by the
 * public tracker. Idempotent, so a retried signup cannot produce two rows.
 */
export const initializeOrganization = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string; accountType?: "standard" | "agency" }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    const accountType = data.accountType === "agency" ? "agency" : "standard";
    return { organizationId: data.organizationId, accountType };
  })
  .handler(async ({ data, context }): Promise<{ organizationId: string }> => {
    const organizationId = await requireOrganization(context.db, data.organizationId);

    // organization_settings is insert-protected from app_user, so this runs on
    // the owner connection — safe, because membership was just proven above.
    const { withOwner } = await import("@/db");
    await withOwner((db) =>
      db.sql(
        `INSERT INTO public.organization_settings (organization_id, account_type)
         VALUES ($1, $2)
         ON CONFLICT (organization_id) DO UPDATE SET account_type = EXCLUDED.account_type`,
        [organizationId, data.accountType],
      ),
    );

    return { organizationId };
  });

/** Currencies the product reports conversion values in. */
export const CURRENCIES = ["EUR", "USD", "GBP", "CAD", "AUD", "CHF", "SEK", "NOK", "DKK"] as const;

/**
 * Workspace defaults.
 *
 * No SECURITY DEFINER needed: app_user holds UPDATE on organization_settings
 * and the write policy already restricts it to owners and admins, so the
 * database refuses a member who should not be changing this.
 */
export const updateWorkspaceSettings = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator(
    (data: { organizationId: string; defaultCurrency?: string; timezone?: string }) => {
      if (!data?.organizationId) throw new Error("organizationId is required");
      const currency = String(data.defaultCurrency ?? "").trim().toUpperCase();
      if (currency && !CURRENCIES.includes(currency as (typeof CURRENCIES)[number])) {
        throw new Error("Unsupported currency");
      }
      const timezone = String(data.timezone ?? "").trim();
      // Validated against the runtime's own zone database rather than a list we
      // would have to maintain.
      if (timezone) {
        try {
          new Intl.DateTimeFormat("en", { timeZone: timezone });
        } catch {
          throw new Error("Unknown timezone");
        }
      }
      return { organizationId: data.organizationId, currency, timezone };
    },
  )
  .handler(async ({ data, context }): Promise<{ ok: boolean }> => {
    const organizationId = await requireOrganization(context.db, data.organizationId);

    const rows = await context.db.sql<{ organization_id: string }>(
      `UPDATE public.organization_settings
          SET default_currency = COALESCE(NULLIF($2, ''), default_currency),
              timezone         = COALESCE(NULLIF($3, ''), timezone)
        WHERE organization_id = $1
        RETURNING organization_id`,
      [organizationId, data.currency, data.timezone],
    );
    // The policy, not the application, decides who may write here — so no rows
    // back means refused rather than missing.
    if (rows.length === 0) throw new Error("Only owners and admins can change workspace settings");

    return { ok: true };
  });

/** The tracker's ingest key. Owners and admins only, enforced by policy. */
export const getIngestKey = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return data;
  })
  .handler(async ({ data, context }): Promise<{ ingestKey: string | null }> => {
    // An agency setting up a client's tracking needs the CLIENT's key, and it
    // is not necessarily a member of that workspace — on one it did not build
    // itself it is only linked. requireOrganization checks membership alone,
    // so it would refuse exactly the case this page exists for.
    //
    // Full access only: this key writes leads into the workspace, so handing
    // it to an agency granted names_only or metrics_only would give away more
    // than the client agreed to.
    const access = await resolveWorkspaceAccess(context.db, data.organizationId);
    if (access.level !== "full") throw new Error("Forbidden");
    const row = await context.db.one<{ ingest_key: string }>(
      `SELECT ingest_key FROM public.organization_settings WHERE organization_id = $1`,
      [access.organizationId],
    );
    return { ingestKey: row?.ingest_key ?? null };
  });

const INCOMING_INTEGRATIONS = ["gtm", "website", "api", "zapier"] as const;

/**
 * Disconnects one incoming install.
 *
 * Those four share a single ingest key, so replacing it stops all of them.
 * Each is marked dismissed at this moment: the integrations list treats one as
 * connected only when a lead arrives after that mark, which is what puts the
 * card back on Set up.
 */
export const disconnectIncoming = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string; integrationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    const integrationId = data.integrationId === "wordpress" ? "website" : data.integrationId;
    if (!INCOMING_INTEGRATIONS.includes(integrationId as (typeof INCOMING_INTEGRATIONS)[number])) {
      throw new Error("Unknown integration");
    }
    return { organizationId: data.organizationId, integrationId };
  })
  .handler(async ({ data, context }): Promise<{ ingestKey: string }> => {
    const access = await resolveWorkspaceAccess(context.db, data.organizationId);
    if (access.level !== "full") throw new Error("Forbidden");
    const dismissed = Object.fromEntries(INCOMING_INTEGRATIONS.map((id) => [id, new Date().toISOString()]));
    const row = await context.db.one<{ ingest_key: string }>(
      `UPDATE public.organization_settings
          SET ingest_key = encode(gen_random_bytes(24), 'hex'),
              incoming_dismissed = incoming_dismissed || $2::jsonb,
              updated_at = now()
        WHERE organization_id = $1
      RETURNING ingest_key`,
      [access.organizationId, JSON.stringify(dismissed)],
    );
    if (!row) throw new Error("Only owners and admins can disconnect tracking");
    return { ingestKey: row.ingest_key };
  });
