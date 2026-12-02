import { createServerFn } from "@tanstack/react-start";
import { requireAuth, requireOrganization } from "@/auth/middleware";

/**
 * Ad platform configuration.
 *
 * Replaces google-ads-settings.functions.ts, meta-ads-settings.functions.ts and
 * integration-status.functions.ts. Google and Meta shared almost all of their
 * shape, so they are one table keyed by (organization, network) and one set of
 * functions rather than two near-identical copies.
 *
 * Credentials are never read or written here — they live in
 * public.ad_platform_credentials, which app_user has no grant on at all.
 */

export type AdNetwork = "google_ads" | "meta_ads" | "linkedin_ads";

export type AdPlatformSettings = {
  network: AdNetwork;
  enabled: boolean;
  accountId: string;
  secondaryId: string | null;
  testEventCode: string | null;
  defaultCurrency: string;
  /** IANA timezone of the selected Google Ads customer, when known. */
  accountTimezone: string | null;
  actionNew: string | null;
  actionQualified: string | null;
  actionWon: string | null;
  actionLost: string | null;
  connectedEmail: string | null;
  connectedAt: string | null;
  /** Whether a usable credential exists. The credential itself never leaves the server. */
  connected: boolean;
};

type SettingsRow = {
  network: AdNetwork;
  enabled: boolean;
  account_id: string | null;
  secondary_id: string | null;
  test_event_code: string | null;
  default_currency: string;
  account_timezone: string | null;
  action_new: string | null;
  action_qualified: string | null;
  action_won: string | null;
  action_lost: string | null;
  connected_email: string | null;
  connected_at: string | null;
  connected: boolean;
};

const toSettings = (r: SettingsRow): AdPlatformSettings => ({
  network: r.network,
  enabled: r.enabled,
  accountId: r.account_id ?? "",
  secondaryId: r.secondary_id,
  testEventCode: r.test_event_code,
  defaultCurrency: r.default_currency,
  accountTimezone: r.account_timezone,
  actionNew: r.action_new,
  actionQualified: r.action_qualified,
  actionWon: r.action_won,
  actionLost: r.action_lost,
  connectedEmail: r.connected_email,
  connectedAt: r.connected_at,
  connected: r.connected,
});

// EXISTS rather than selecting the token: the boolean is all the client needs,
// and app_user cannot read the credentials table anyway.
const SETTINGS_SELECT = `
  s.network, s.enabled, s.account_id, s.secondary_id, s.test_event_code,
  s.default_currency, s.account_timezone,
  s.action_new, s.action_qualified, s.action_won, s.action_lost,
  s.connected_email, s.connected_at,
  -- Not an EXISTS against ad_platform_credentials: app_user has no grant on
  -- that table, so the subquery made this whole SELECT fail with "permission
  -- denied" and every workspace read as not connected.
  app.ad_platform_connected(s.organization_id, s.network) AS connected
`;

export const listAdPlatformSettings = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return data;
  })
  .handler(async ({ data, context }): Promise<AdPlatformSettings[]> => {
    const organizationId = await requireOrganization(context.db, data.organizationId);
    const rows = await context.db.sql<SettingsRow>(
      `SELECT ${SETTINGS_SELECT}
         FROM public.ad_platform_settings s
        WHERE s.organization_id = $1
     ORDER BY s.network`,
      [organizationId],
    );
    return rows.map(toSettings);
  });

export const saveAdPlatformSettings = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator(
    (data: {
      organizationId: string;
      network: AdNetwork;
      enabled?: boolean;
      accountId?: string;
      secondaryId?: string | null;
      testEventCode?: string | null;
      defaultCurrency?: string;
      accountTimezone?: string | null;
      actionNew?: string | null;
      actionQualified?: string | null;
      actionWon?: string | null;
      actionLost?: string | null;
    }) => {
      if (!data?.organizationId) throw new Error("organizationId is required");
      if (!["google_ads", "meta_ads", "linkedin_ads"].includes(data.network)) {
        throw new Error("Unknown network");
      }
      // Google customer ids are 6-12 digits; Meta pixel ids are numeric too.
      if (data.accountId && !/^\d{6,20}$/.test(data.accountId.replace(/\D/g, ""))) {
        throw new Error("Account id must be 6–20 digits");
      }
      return data;
    },
  )
  .handler(async ({ data, context }): Promise<{ ok: boolean }> => {
    const organizationId = await requireOrganization(context.db, data.organizationId);

    // The write policy requires owner or admin, so a plain member's update
    // affects no rows and this reports it rather than failing silently.
    return writeSettings(context.db, organizationId, data.network, {
      enabled: data.enabled,
      accountId: data.accountId,
      secondaryId: data.secondaryId,
      testEventCode: data.testEventCode,
      defaultCurrency: data.defaultCurrency,
      accountTimezone: data.accountTimezone,
      actionNew: data.actionNew,
      actionQualified: data.actionQualified,
      actionWon: data.actionWon,
      actionLost: data.actionLost,
    });
  });

/**
 * How far along an ad platform actually is.
 *
 *   not_connected — no credential has been stored
 *   needs_config  — credential held, but no account chosen, no stage mapped to
 *                   a conversion action, or the integration switched off, so
 *                   nothing can ever be uploaded
 *   active        — credential, account, at least one mapped stage, enabled
 */
export type AdNetworkStatus = "not_connected" | "needs_config" | "active";

export type IntegrationStatuses = {
  incomingConnectedIds: string[];
  googleAds: AdNetworkStatus;
  metaAds: AdNetworkStatus;
  /** @deprecated True for anything past not_connected; prefer the status. */
  googleAdsConnected: boolean;
  /** @deprecated True for anything past not_connected; prefer the status. */
  metaAdsConnected: boolean;
};

/**
 * Which integrations this organization has actually used or connected.
 *
 * The Supabase version fetched every lead's raw_payload to derive the incoming
 * list. This asks Postgres for the distinct set instead.
 */
export const getIntegrationStatuses = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return data;
  })
  .handler(async ({ data, context }): Promise<IntegrationStatuses> => {
    const organizationId = await requireOrganization(context.db, data.organizationId);

    const [incoming, dismissedRow, connected] = await Promise.all([
      context.db.sql<{ integration_id: string; last_at: string }>(
        `SELECT COALESCE(NULLIF(raw_payload->>'integration_id', ''), 'gtm') AS integration_id,
                max(created_at) AS last_at
           FROM public.leads
          WHERE organization_id = $1
       GROUP BY 1`,
        [organizationId],
      ),
      context.db.one<{ incoming_dismissed: Record<string, string> | null }>(
        `SELECT incoming_dismissed FROM public.organization_settings WHERE organization_id = $1`,
        [organizationId],
      ),
      context.db.sql<{
        network: AdNetwork;
        connected: boolean;
        enabled: boolean;
        has_account: boolean;
        actions: number;
      }>(
        // Same reason as SETTINGS_SELECT: the EXISTS here read a table app_user
        // cannot see, so this whole statement failed and the integrations page
        // reported every network as disconnected.
        `SELECT s.network,
                app.ad_platform_connected(s.organization_id, s.network) AS connected,
                s.enabled,
                s.account_id IS NOT NULL AND s.account_id <> '' AS has_account,
                (CASE WHEN COALESCE(s.action_new, '')       <> '' THEN 1 ELSE 0 END
               + CASE WHEN COALESCE(s.action_qualified, '') <> '' THEN 1 ELSE 0 END
               + CASE WHEN COALESCE(s.action_won, '')       <> '' THEN 1 ELSE 0 END
               + CASE WHEN COALESCE(s.action_lost, '')      <> '' THEN 1 ELSE 0 END) AS actions
           FROM public.ad_platform_settings s
          WHERE s.organization_id = $1`,
        [organizationId],
      ),
    ]);

    // "wordpress" is the old id for "website"; both are still accepted.
    const KNOWN = ["gtm", "website", "wordpress", "api", "zapier"];
    /**
     * Holding a credential is not the same as being set up.
     *
     * A workspace can finish the OAuth round trip, or paste a token, and still
     * have no account selected, no stage mapped to a conversion action, or the
     * whole thing switched off — in which case nothing will ever be uploaded.
     * Reporting that as "Connected" is the tick people trust right up until
     * they ask why the ad platform shows nothing.
     */
    const statusOf = (n: AdNetwork): AdNetworkStatus => {
      const r = connected.find((x) => x.network === n);
      if (!r || !r.connected) return "not_connected";
      if (!r.has_account || Number(r.actions) === 0 || !r.enabled) return "needs_config";
      return "active";
    };

    const dismissed = dismissedRow?.incoming_dismissed ?? {};
    return {
      incomingConnectedIds: incoming
        .map((r) => ({
          id: r.integration_id === "wordpress" ? "website" : r.integration_id,
          lastAt: r.last_at,
        }))
        .filter((r) => KNOWN.includes(r.id))
        .filter((r) => {
          const mark = dismissed[r.id];
          // Dismissed installs stay on Set up until a lead arrives after the disconnect.
          return !mark || new Date(r.lastAt).getTime() > new Date(mark).getTime();
        })
        .map((r) => r.id),
      googleAds: statusOf("google_ads"),
      metaAds: statusOf("meta_ads"),
      // Kept so nothing that only asks "is there a credential" breaks; the
      // status above is what the integrations page should use.
      googleAdsConnected: statusOf("google_ads") !== "not_connected",
      metaAdsConnected: statusOf("meta_ads") !== "not_connected",
    };
  });

/**
 * Begins the Google Ads OAuth flow and returns the consent URL.
 *
 * Replaces the old unauthenticated GET /api/public/oauth/google-ads/start,
 * which accepted a workspace key from the query string — anyone could have
 * bound their own Google account to another tenant's workspace. Membership is
 * now proven before the state row is written, and the state row is the only
 * thing that tells the callback which organization to attach the token to.
 */
export const startGoogleAdsOAuth = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string; redirectOrigin: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    if (!data?.redirectOrigin) throw new Error("redirectOrigin is required");
    return data;
  })
  .handler(async ({ data, context }): Promise<{ url: string }> => {
    const organizationId = await requireOrganization(context.db, data.organizationId);

    const isAdmin = await context.db.one<{ ok: boolean }>(
      `SELECT app.has_role($1, ARRAY['owner','admin']) AS ok`,
      [organizationId],
    );
    if (!isAdmin?.ok) throw new Error("Only owners and admins can connect integrations");

    const clientId = process.env.GOOGLE_ADS_OAUTH_CLIENT_ID;
    if (!clientId) throw new Error("Google Ads OAuth is not configured on this server");

    const state = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");

    const { withOwner } = await import("@/db");
    await withOwner((db) =>
      db.sql(
        `INSERT INTO public.oauth_states (state, organization_id, network)
         VALUES ($1, $2, 'google_ads')`,
        [state, organizationId],
      ),
    );

    const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    auth.searchParams.set("client_id", clientId);
    auth.searchParams.set(
      "redirect_uri",
      `${data.redirectOrigin}/api/public/oauth/google-ads/callback`,
    );
    auth.searchParams.set("response_type", "code");
    const { googleAdsScopes } = await import("./google-ads.server");
    auth.searchParams.set("scope", googleAdsScopes());
    auth.searchParams.set("access_type", "offline");
    // Forces a refresh token to be issued, and shows the account picker.
    auth.searchParams.set("prompt", "consent select_account");
    auth.searchParams.set("include_granted_scopes", "true");
    auth.searchParams.set("state", state);

    return { url: auth.toString() };
  });

// --- network-specific wrappers ---------------------------------------------
// The UI pages are per-network, so these present the unified table in the shape
// each page expects. All of them are authenticated and membership-checked;
// the previous versions were neither.

async function oneNetwork(
  db: { one: <T>(t: string, p?: unknown[]) => Promise<T | null> },
  organizationId: string,
  network: AdNetwork,
): Promise<AdPlatformSettings | null> {
  const row = await db.one<SettingsRow>(
    `SELECT ${SETTINGS_SELECT}
       FROM public.ad_platform_settings s
      WHERE s.organization_id = $1 AND s.network = $2::ad_network`,
    [organizationId, network],
  );
  return row ? toSettings(row) : null;
}

/**
 * The per-network pages read snake_case fields named after the old two-table
 * layout. These views keep that contract so the UI did not have to change with
 * the schema; the unified shape is what the rest of the app uses.
 */
export type GoogleAdsSettingsView = {
  enabled: boolean;
  customer_id: string;
  login_customer_id: string | null;
  default_currency: string;
  account_timezone: string | null;
  conversion_action_new: string | null;
  conversion_action_qualified: string | null;
  conversion_action_won: string | null;
  conversion_action_lost: string | null;
  oauth_email: string | null;
  connected_at: string | null;
  connected: boolean;
};

export type MetaAdsSettingsView = {
  enabled: boolean;
  pixel_id: string;
  test_event_code: string | null;
  default_currency: string;
  event_name_new: string | null;
  event_name_qualified: string | null;
  event_name_won: string | null;
  event_name_lost: string | null;
  connected_at: string | null;
  connected: boolean;
};

const toGoogleView = (s: AdPlatformSettings): GoogleAdsSettingsView => ({
  enabled: s.enabled,
  customer_id: s.accountId,
  login_customer_id: s.secondaryId,
  default_currency: s.defaultCurrency,
  account_timezone: s.accountTimezone,
  conversion_action_new: s.actionNew,
  conversion_action_qualified: s.actionQualified,
  conversion_action_won: s.actionWon,
  conversion_action_lost: s.actionLost,
  oauth_email: s.connectedEmail,
  connected_at: s.connectedAt,
  connected: s.connected,
});

const toMetaView = (s: AdPlatformSettings): MetaAdsSettingsView => ({
  enabled: s.enabled,
  pixel_id: s.accountId,
  test_event_code: s.testEventCode,
  default_currency: s.defaultCurrency,
  event_name_new: s.actionNew,
  event_name_qualified: s.actionQualified,
  event_name_won: s.actionWon,
  event_name_lost: s.actionLost,
  connected_at: s.connectedAt,
  connected: s.connected,
});

export const getGoogleAdsSettings = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return data;
  })
  .handler(async ({ data, context }) => {
    const orgId = await requireOrganization(context.db, data.organizationId);
    const row = await oneNetwork(context.db, orgId, "google_ads");
    return { settings: row ? toGoogleView(row) : null };
  });

export const getMetaAdsSettings = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return data;
  })
  .handler(async ({ data, context }) => {
    const orgId = await requireOrganization(context.db, data.organizationId);
    const row = await oneNetwork(context.db, orgId, "meta_ads");
    return { settings: row ? toMetaView(row) : null };
  });

/** Accepts the per-network form shape the settings pages submit. */
export const saveGoogleAdsSettings = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator(
    (data: {
      organizationId: string;
      enabled?: boolean;
      customer_id?: string;
      login_customer_id?: string | null;
      default_currency?: string;
      account_timezone?: string | null;
      conversion_action_new?: string | null;
      conversion_action_qualified?: string | null;
      conversion_action_won?: string | null;
      conversion_action_lost?: string | null;
    }) => {
      if (!data?.organizationId) throw new Error("organizationId is required");
      if (data.customer_id && !/^\d{6,20}$/.test(data.customer_id.replace(/\D/g, ""))) {
        throw new Error("Customer id must be 6–20 digits");
      }
      if (data.account_timezone) {
        try {
          new Intl.DateTimeFormat("en", { timeZone: data.account_timezone });
        } catch {
          throw new Error("Unknown account timezone");
        }
      }
      return data;
    },
  )
  .handler(async ({ data, context }): Promise<{ ok: boolean }> => {
    const orgId = await requireOrganization(context.db, data.organizationId);
    // "Sending on" used to save happily with no account and no conversion
    // action, so the switch said conversions were flowing while every upload
    // skipped. Refuse the combination rather than let the page claim it.
    if (data.enabled) {
      const current = await oneNetwork(context.db, orgId, "google_ads");
      const accountId = data.customer_id ?? current?.accountId ?? "";
      const actions = [
        data.conversion_action_new ?? current?.actionNew,
        data.conversion_action_qualified ?? current?.actionQualified,
        data.conversion_action_won ?? current?.actionWon,
        data.conversion_action_lost ?? current?.actionLost,
      ].filter(Boolean);

      if (!current?.connected) throw new Error("Connect Google Ads before switching sending on.");
      if (!accountId) throw new Error("Pick the Google Ads account before switching sending on.");
      if (actions.length === 0) {
        throw new Error(
          "Choose a conversion action for at least one stage before switching sending on.",
        );
      }
    }

    return writeSettings(context.db, orgId, "google_ads", {
      enabled: data.enabled,
      accountId: data.customer_id,
      secondaryId: data.login_customer_id,
      defaultCurrency: data.default_currency,
      accountTimezone: data.account_timezone,
      actionNew: data.conversion_action_new,
      actionQualified: data.conversion_action_qualified,
      actionWon: data.conversion_action_won,
      actionLost: data.conversion_action_lost,
    });
  });

export const saveMetaAdsSettings = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator(
    (data: {
      organizationId: string;
      enabled?: boolean;
      pixel_id?: string;
      access_token?: string;
      test_event_code?: string | null;
      default_currency?: string;
      event_name_new?: string | null;
      event_name_qualified?: string | null;
      event_name_won?: string | null;
      event_name_lost?: string | null;
    }) => {
      if (!data?.organizationId) throw new Error("organizationId is required");
      return data;
    },
  )
  .handler(async ({ data, context }): Promise<{ ok: boolean }> => {
    const orgId = await requireOrganization(context.db, data.organizationId);

    const result = await writeSettings(context.db, orgId, "meta_ads", {
      enabled: data.enabled,
      accountId: data.pixel_id,
      testEventCode: data.test_event_code,
      defaultCurrency: data.default_currency,
      actionNew: data.event_name_new,
      actionQualified: data.event_name_qualified,
      actionWon: data.event_name_won,
      actionLost: data.event_name_lost,
    });

    // Meta uses a pasted system-user token rather than OAuth. An empty string
    // means "leave the stored token alone".
    if (data.access_token && data.access_token.trim()) {
      const { withOwner } = await import("@/db");
      await withOwner((db) =>
        db.sql(
          `INSERT INTO public.ad_platform_credentials (organization_id, network, access_token)
           VALUES ($1, 'meta_ads', $2)
           ON CONFLICT (organization_id, network)
           DO UPDATE SET access_token = EXCLUDED.access_token`,
          [orgId, data.access_token!.trim()],
        ),
      );
    }

    return result;
  });

/** Shared upsert used by both per-network save functions. */
async function writeSettings(
  db: { sql: <T>(t: string, p?: unknown[]) => Promise<T[]> },
  organizationId: string,
  network: AdNetwork,
  v: {
    enabled?: boolean;
    accountId?: string | null;
    secondaryId?: string | null;
    testEventCode?: string | null;
    defaultCurrency?: string | null;
    accountTimezone?: string | null;
    actionNew?: string | null;
    actionQualified?: string | null;
    actionWon?: string | null;
    actionLost?: string | null;
  },
): Promise<{ ok: boolean }> {
  const rows = await db.sql<{ organization_id: string }>(
    `INSERT INTO public.ad_platform_settings AS s
       (organization_id, network, enabled, account_id, secondary_id, test_event_code,
        default_currency, account_timezone,
        action_new, action_qualified, action_won, action_lost)
     VALUES ($1, $2::ad_network, COALESCE($3, false), $4, $5, $6,
             COALESCE($7, 'EUR'), $8, $9, $10, $11, $12)
     ON CONFLICT (organization_id, network) DO UPDATE SET
       enabled          = COALESCE($3,  s.enabled),
       account_id       = COALESCE($4,  s.account_id),
       secondary_id     = COALESCE($5,  s.secondary_id),
       test_event_code  = COALESCE($6,  s.test_event_code),
       default_currency = COALESCE($7,  s.default_currency),
       account_timezone = COALESCE($8,  s.account_timezone),
       action_new       = COALESCE($9,  s.action_new),
       action_qualified = COALESCE($10, s.action_qualified),
       action_won       = COALESCE($11, s.action_won),
       action_lost      = COALESCE($12, s.action_lost)
     RETURNING organization_id`,
    [
      organizationId,
      network,
      v.enabled ?? null,
      v.accountId ?? null,
      v.secondaryId ?? null,
      v.testEventCode ?? null,
      v.defaultCurrency ?? null,
      v.accountTimezone ?? null,
      v.actionNew ?? null,
      v.actionQualified ?? null,
      v.actionWon ?? null,
      v.actionLost ?? null,
    ],
  );

  if (rows.length === 0) throw new Error("Only owners and admins can change integrations");
  return { ok: true };
}

/**
 * Forgets the stored credential. The settings row survives so config is kept.
 *
 * For Google the grant is also revoked at Google, so disconnecting ends the
 * access rather than only forgetting how to use it. Deleting our row alone
 * left the authorization sitting in the user's Google account indefinitely,
 * which is not what "disconnect" says to anyone reading the button.
 */
async function disconnect(
  organizationId: string,
  network: AdNetwork,
): Promise<{ ok: true; revokedAtGoogle: boolean; note: string | null }> {
  const { withOwner } = await import("@/db");
  return withOwner(async (db) => {
    // Read before deleting: revoking needs the token, and the delete is what
    // guarantees we have stopped using it even if Google never answers.
    const held =
      network === "google_ads"
        ? await db.one<{ refresh_token: string | null; connected_email: string | null }>(
            `SELECT c.refresh_token, s.connected_email
               FROM public.ad_platform_credentials c
          LEFT JOIN public.ad_platform_settings s
                 ON s.organization_id = c.organization_id AND s.network = c.network
              WHERE c.organization_id = $1 AND c.network = $2::ad_network`,
            [organizationId, network],
          )
        : null;

    // Google keeps one grant per Google account for our OAuth client, so
    // revoking here would also end a Tag Manager connection (or a Google Ads
    // connection in another workspace) made with the same Google account.
    let decision: { revoke: boolean; note: string | null } = { revoke: false, note: null };
    if (network === "google_ads") {
      const { otherGoogleGrantHolders } = await import("@/lib/google-grant.server");
      const { decideGoogleRevoke } = await import("@/lib/google-grant");
      decision = decideGoogleRevoke({
        network: "google_ads",
        held: !!held?.refresh_token,
        otherHolders: held?.refresh_token
          ? await otherGoogleGrantHolders(db, organizationId, "google_ads", held.connected_email)
          : [],
      });
    }

    await db.sql(
      `DELETE FROM public.ad_platform_credentials
        WHERE organization_id = $1 AND network = $2::ad_network`,
      [organizationId, network],
    );

    let revokedAtGoogle = false;
    let note = decision.note;
    if (decision.revoke && held?.refresh_token) {
      const { revokeGoogleGrant } = await import("@/lib/google-ads.server");
      revokedAtGoogle = await revokeGoogleGrant(held.refresh_token);
      if (!revokedAtGoogle) {
        // Our copy is gone either way; say so rather than failing the
        // disconnect, so the record shows the grant may still be listed in
        // the user's Google account.
        console.warn("[disconnect] google grant not revoked at Google", { organizationId });
        note =
          "Leadlogr deleted its copy, but Google did not confirm the revocation. You can remove Leadlogr at myaccount.google.com/permissions.";
      }
    }
    await db.sql(
      `UPDATE public.ad_platform_settings
          SET enabled = false, connected_email = NULL, connected_at = NULL
        WHERE organization_id = $1 AND network = $2::ad_network`,
      [organizationId, network],
    );
    return { ok: true as const, revokedAtGoogle, note };
  });
}

export const disconnectGoogleAds = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return data;
  })
  .handler(async ({ data, context }) => {
    const orgId = await requireOrganization(context.db, data.organizationId);
    const allowed = await context.db.one<{ ok: boolean }>(
      `SELECT app.has_role($1, ARRAY['owner','admin']) AS ok`,
      [orgId],
    );
    if (!allowed?.ok) throw new Error("Only owners and admins can disconnect integrations");
    return disconnect(orgId, "google_ads");
  });

export const disconnectMetaAds = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return data;
  })
  .handler(async ({ data, context }) => {
    const orgId = await requireOrganization(context.db, data.organizationId);
    const allowed = await context.db.one<{ ok: boolean }>(
      `SELECT app.has_role($1, ARRAY['owner','admin']) AS ok`,
      [orgId],
    );
    if (!allowed?.ok) throw new Error("Only owners and admins can disconnect integrations");
    return disconnect(orgId, "meta_ads");
  });

/** Reads a credential on the owner connection, after membership is proven. */
async function credentialFor(organizationId: string, network: AdNetwork) {
  const { withOwner } = await import("@/db");
  return withOwner((db) =>
    db.one<{ refresh_token: string | null; access_token: string | null }>(
      `SELECT refresh_token, access_token FROM public.ad_platform_credentials
        WHERE organization_id = $1 AND network = $2::ad_network`,
      [organizationId, network],
    ),
  );
}

export type GoogleAdsCustomer = {
  id: string;
  descriptiveName: string;
  currencyCode: string;
  timeZone: string;
  /** A manager (MCC). Not selectable: conversions go to a client account. */
  manager: boolean;
  /** How far below the connected user's own access this account sits. */
  level: number;
  /** login-customer-id for this account, resolved for the customer. */
  loginCustomerId: string;
  /** The manager it was reached through, for grouping the picker. */
  via: string;
};

export const listGoogleAdsCustomers = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return data;
  })
  .handler(
    async ({
      data,
      context,
    }): Promise<{ customers: GoogleAdsCustomer[]; error: string | null }> => {
      const orgId = await requireOrganization(context.db, data.organizationId);
      const { buildGoogleAdsCreds, listAdsAccounts } = await import("./google-ads.server");

      const cred = await credentialFor(orgId, "google_ads");
      const creds = buildGoogleAdsCreds(cred?.refresh_token);
      if (!creds) return { customers: [], error: "not_connected" };

      try {
        // The whole hierarchy, not just the accounts the connected user is
        // named on -- an agency is named on its MCC, and the client they want
        // to report conversions for is two levels below it.
        const { accounts } = await listAdsAccounts(creds);
        return { customers: accounts, error: null };
      } catch (e) {
        return { customers: [], error: e instanceof Error ? e.message : "list_failed" };
      }
    },
  );

export const listGoogleAdsConversionActions = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator(
    (data: { organizationId: string; customerId: string; loginCustomerId?: string }) => {
      if (!data?.organizationId || !data?.customerId) throw new Error("Invalid input");
      return data;
    },
  )
  .handler(async ({ data, context }) => {
    const orgId = await requireOrganization(context.db, data.organizationId);
    const { buildGoogleAdsCreds, listConversionActions } = await import("./google-ads.server");

    const cred = await credentialFor(orgId, "google_ads");
    const creds = buildGoogleAdsCreds(cred?.refresh_token);
    if (!creds) return { actions: [], error: "not_connected" as string | null };

    try {
      const all = await listConversionActions(creds, data.customerId, data.loginCustomerId);
      // Only the ones Google will actually accept an upload for. The count of
      // the rest is returned so the page can tell "this account has none" from
      // "this account has some, but not of the kind that can receive uploads" —
      // two problems with completely different answers.
      return {
        actions: all.filter((a) => a.uploadable),
        unusableCount: all.length - all.filter((a) => a.uploadable).length,
        error: null as string | null,
      };
    } catch (e) {
      return {
        actions: [],
        unusableCount: 0,
        error: e instanceof Error ? e.message : "list_failed",
      };
    }
  });

/**
 * Creates the recommended Leadlogr UPLOAD_CLICKS conversion actions in Google
 * Ads (or reuses them if the names already exist) and returns a stage → id map
 * so the UI can preselect without sending the user to ads.google.com.
 */
export const ensureGoogleAdsConversionActions = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator(
    (data: { organizationId: string; customerId: string; loginCustomerId?: string }) => {
      if (!data?.organizationId || !data?.customerId) throw new Error("Invalid input");
      return data;
    },
  )
  .handler(async ({ data, context }) => {
    const orgId = await requireOrganization(context.db, data.organizationId);
    const { buildGoogleAdsCreds, ensureLeadlogrConversionActions } = await import(
      "./google-ads.server"
    );

    const cred = await credentialFor(orgId, "google_ads");
    const creds = buildGoogleAdsCreds(cred?.refresh_token);
    if (!creds) {
      return {
        actions: [] as Array<{ id: string; name: string; category: string; status: string; type: string; uploadable: boolean }>,
        created: [] as string[],
        reused: [] as string[],
        mapping: {} as Record<string, string>,
        error: "not_connected" as string | null,
      };
    }

    try {
      const result = await ensureLeadlogrConversionActions(
        creds,
        data.customerId,
        data.loginCustomerId,
      );
      return {
        actions: result.actions.filter((a) => a.uploadable),
        created: result.created,
        reused: result.reused,
        mapping: result.mapping,
        error: null as string | null,
      };
    } catch (e) {
      return {
        actions: [],
        created: [],
        reused: [],
        mapping: {},
        error: e instanceof Error ? e.message : "create_failed",
      };
    }
  });

export type GoogleAdsReadiness = {
  connected: boolean;
  connectedEmail: string | null;
  accountSelected: boolean;
  /** Pipeline stages with a conversion action chosen, out of the four reported. */
  stagesMapped: number;
  stagesTotal: number;
  /** True when every step the customer controls is done. */
  ready: boolean;
  enabled: boolean;
};

/**
 * What still has to happen before conversions can reach Google.
 *
 * Built because every unfinished step produced the same outcome — nothing —
 * and there was no way to tell which one was missing, or whether the silence
 * was correct (a lead with no Google click) or a misconfiguration.
 *
 * Reports only the steps the customer owns. Whether Leadlogr's own Google Cloud
 * project is approved for live accounts is our onboarding, not theirs, so it is
 * not a row here; the calls that hit it return one neutral sentence instead.
 */
export const getGoogleAdsReadiness = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return data;
  })
  .handler(async ({ data, context }): Promise<GoogleAdsReadiness> => {
    const orgId = await requireOrganization(context.db, data.organizationId);
    const row = await oneNetwork(context.db, orgId, "google_ads");

    const stages = [row?.actionNew, row?.actionQualified, row?.actionWon, row?.actionLost];
    const stagesMapped = stages.filter((a) => !!a).length;
    const connected = !!row?.connected;
    const accountSelected = !!row?.accountId;

    return {
      connected,
      connectedEmail: row?.connectedEmail ?? null,
      accountSelected,
      stagesMapped,
      stagesTotal: stages.length,
      // One mapped stage is enough to send something; four is the full set.
      ready: connected && accountSelected && stagesMapped > 0,
      enabled: !!row?.enabled,
    };
  });

/**
 * Runs the real upload path against Google and reports what came back, without
 * recording a conversion.
 *
 * The point is confidence: every other signal here is indirect. This exercises
 * the credential, the account, the conversion action and the payload shape in
 * one go, and Google's validateOnly means a successful test leaves nothing
 * behind in the advertiser's account.
 */
export const testGoogleAdsConnection = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return data;
  })
  .handler(async ({ data, context }): Promise<{ ok: boolean; message: string }> => {
    const orgId = await requireOrganization(context.db, data.organizationId);
    const row = await oneNetwork(context.db, orgId, "google_ads");

    if (!row?.connected) return { ok: false, message: "Connect Google Ads first." };
    if (!row.accountId) return { ok: false, message: "Pick the Google Ads account first." };
    const action = row.actionWon ?? row.actionQualified ?? row.actionNew ?? row.actionLost;
    if (!action)
      return { ok: false, message: "Choose a conversion action for at least one stage." };

    const { buildGoogleAdsCreds, uploadClickConversion, formatConversionDateTime } =
      await import("./google-ads.server");
    const cred = await credentialFor(orgId, "google_ads");
    const creds = buildGoogleAdsCreds(cred?.refresh_token);
    if (!creds) return { ok: false, message: "Connect Google Ads first." };

    try {
      const result = await uploadClickConversion(creds, {
        customerId: row.accountId,
        loginCustomerId: row.secondaryId ?? undefined,
        conversionActionId: action,
        // A click id that cannot match a real click: Google still checks the
        // account, the conversion action and the payload around it.
        gclid: "LEADLOGR_CONNECTION_TEST",
        conversionDateTime: formatConversionDateTime(
          new Date(),
          row.accountTimezone || "UTC",
        ),
        orderId: `leadlogr-test:${Date.now()}`,
        validateOnly: true,
      });
      if (result.ok) {
        return { ok: true, message: "Google accepted a test conversion. Everything is wired up." };
      }
      return { ok: false, message: result.error ?? "Google rejected the test conversion." };
    } catch (err) {
      const raw = err instanceof Error ? err.message : "";
      // The token endpoint throws rather than returning a response, so this
      // never reaches the Ads API error classifier.
      if (raw.includes("invalid_grant")) {
        const { RECONNECT_NEEDED } = await import("./google-ads.server");
        return { ok: false, message: RECONNECT_NEEDED };
      }
      return { ok: false, message: raw || "The test could not run." };
    }
  });

export const testMetaAdsConnection = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return data;
  })
  .handler(async ({ data, context }) => {
    const orgId = await requireOrganization(context.db, data.organizationId);
    const settings = await oneNetwork(context.db, orgId, "meta_ads");
    const cred = await credentialFor(orgId, "meta_ads");
    if (!settings?.accountId || !cred?.access_token) {
      return { ok: false, error: "not_connected" };
    }
    const { verifyMetaCapi } = await import("./meta-capi.server");
    return verifyMetaCapi({
      pixelId: settings.accountId,
      accessToken: cred.access_token,
      testEventCode: settings.testEventCode,
    });
  });

export type ConversionUploadRow = {
  id: string;
  lead_id: string;
  lead_name: string | null;
  network: AdNetwork;
  stage: string;
  status: string;
  value: string | null;
  currency: string | null;
  click_id_type: string | null;
  error: string | null;
  attempted_at: string | null;
  succeeded_at: string | null;
};

export const listConversionUploads = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .inputValidator((data: { organizationId: string; limit?: number }) => {
    if (!data?.organizationId) throw new Error("organizationId is required");
    return { organizationId: data.organizationId, limit: Math.min(data.limit ?? 50, 200) };
  })
  .handler(async ({ data, context }): Promise<{ uploads: ConversionUploadRow[] }> => {
    const orgId = await requireOrganization(context.db, data.organizationId);
    const uploads = await context.db.sql<ConversionUploadRow>(
      `SELECT u.id, u.lead_id,
              COALESCE(NULLIF(trim(l.name), ''), NULLIF(trim(l.email), ''), 'Lead') AS lead_name,
              u.network, u.stage::text AS stage, u.status::text AS status,
              u.value, u.currency, u.click_id_type, u.error, u.attempted_at, u.succeeded_at
         FROM public.conversion_uploads u
    LEFT JOIN public.leads l ON l.id = u.lead_id
        WHERE u.organization_id = $1
     ORDER BY COALESCE(u.attempted_at, u.created_at) DESC
        LIMIT $2`,
      [orgId, data.limit],
    );
    return { uploads };
  });
