import { createFileRoute, Link, Outlet, useLocation } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { disconnectCrm, listCrmConnections } from "@/lib/crm-sync.functions";
import { useMemo, useState } from "react";
import { PageHeader } from "@/components/leadlogr/page-header";
import { IntegrationLogo } from "@/components/leadlogr/integration-logo";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { useAccount } from "@/lib/account-context";
import { disconnectGoogleAds, disconnectMetaAds, getIntegrationStatuses } from "@/lib/integrations.functions";
import { rotateIngestKey } from "@/lib/organization.functions";
import { Check } from "lucide-react";
import { toast } from "sonner";

export const Route = createFileRoute("/app/integrations")({
  staticData: { width: "wide" },
  head: () => ({ meta: [{ title: "Integrations — Leadlogr" }] }),
  component: IntegrationsPage,
});

type IntegrationItem = {
  id: string;
  name: string;
  description: string;
  setupTo?: "/app/tracking" | "/app/integrations/google-ads" | "/app/integrations/meta-ads";
  /** CRM providers all share one setup route, parameterised by provider. */
  crmProvider?: string;
  comingSoon?: boolean;
};

const incoming: IntegrationItem[] = [
  {
    id: "gtm",
    name: "Google Tag Manager",
    setupTo: "/app/tracking",
    description:
      "Manage and deploy marketing tags without modifying code. Track conversions, site analytics, and remarketing with ease.",
  },
  {
    id: "website",
    name: "Website snippet",
    setupTo: "/app/tracking",
    description:
      "One script tag for any site you can edit the HTML of — WordPress, Framer, Webflow, Squarespace, Shopify or hand-written. Finds the forms itself; nothing to configure per form.",
  },
  {
    id: "api",
    name: "REST API",
    setupTo: "/app/tracking",
    description:
      "Post leads straight to Leadlogr from your own backend or form handler. One endpoint, one key, JSON in.",
  },
  {
    id: "zapier",
    name: "Zapier",
    setupTo: "/app/tracking",
    description:
      "Send leads in from anything Zapier connects to, using a Webhooks POST step. No Leadlogr Zapier app needed.",
  },
];

const outgoing: IntegrationItem[] = [
  {
    id: "google-ads",
    name: "Google Ads",
    setupTo: "/app/integrations/google-ads",
    description:
      "Send conversion data to Google Ads to optimize campaigns and improve ROI. Track leads, purchases, and custom conversion events.",
  },
  {
    id: "meta-ads",
    name: "Meta Ads",
    setupTo: "/app/integrations/meta-ads",
    description:
      "Send conversion events to Meta (Facebook & Instagram) via the Conversions API for better campaign optimization and audience targeting across Meta platforms.",
  },
  {
    id: "microsoft-ads",
    name: "Microsoft Ads",
    description:
      "Track conversions in Microsoft Advertising (Bing Ads) to optimize your search campaigns and improve performance on the Microsoft network.",
    comingSoon: true,
  },
  {
    id: "linkedin-ads",
    name: "LinkedIn Ads",
    description:
      "Feed lead conversion data back to LinkedIn to build more effective B2B audiences and optimize your ad spend.",
    comingSoon: true,
  },
  {
    id: "ga4",
    name: "Google Analytics 4",
    description:
      "Send enhanced conversion data to Google Analytics 4 to improve attribution and measurement accuracy across your marketing channels.",
    comingSoon: true,
  },
  {
    id: "bigquery",
    name: "Google BigQuery",
    description:
      "Securely warehouse your lead data in Google BigQuery for advanced analytics and custom reporting.",
    comingSoon: true,
  },
  {
    id: "gtm-server",
    name: "GTM Server Container",
    description:
      "Leverage server-side tracking to securely route lead data from Leadlogr to all your connected marketing platforms via GTM.",
    comingSoon: true,
  },
  {
    id: "tiktok-ads",
    name: "TikTok Ads",
    description:
      "Sync lead data directly to TikTok to optimize your short-form video advertising campaigns and lead generation performance.",
    comingSoon: true,
  },
  {
    id: "reddit-ads",
    name: "Reddit Ads",
    description:
      "Export lead conversions to Reddit to optimize your ad spend and build more effective community-driven audiences.",
    comingSoon: true,
  },
  {
    id: "x-ads",
    name: "X Ads",
    description:
      "Send lead conversion events to X (Twitter) to enhance your advertising performance and audience insights.",
    comingSoon: true,
  },
  {
    id: "snapchat-ads",
    name: "Snapchat Ads",
    description:
      "Automatically sync lead conversion data to Snapchat to improve targeting and ROI for your mobile campaigns.",
    comingSoon: true,
  },
];

const updating: IntegrationItem[] = [
  {
    id: "pipedrive",
    name: "Pipedrive",
    description:
      "Automatically track lead conversion success by importing deal updates and activity tags from your Pipedrive sales pipeline.",
    crmProvider: "pipedrive",
  },
  {
    id: "zoho",
    name: "Zoho CRM",
    description:
      "Maintain accurate lead lifecycle data by updating Leadlogr statuses based on your Zoho CRM deal stages and pipeline movements.",
    crmProvider: "zoho",
  },
  {
    id: "odoo",
    name: "Odoo CRM",
    description:
      "Sync Odoo CRM opportunity stage changes back to Leadlogr using webhook-based stage ID mapping.",
    crmProvider: "odoo",
  },
  {
    id: "monday",
    name: "Monday.com",
    description:
      "Bridge your project management and lead tracking by syncing board updates and column statuses from Monday.com back to Leadlogr.",
    crmProvider: "monday",
  },
  {
    id: "clickup",
    name: "ClickUp",
    description:
      "Sync lead progression by mapping your ClickUp task statuses and tags to automatically update lead qualification in Leadlogr.",
    crmProvider: "clickup",
  },
  {
    id: "teamleader",
    name: "Teamleader",
    description:
      "Ensure your marketing data stays current by syncing customer status changes and milestone updates directly from Teamleader.",
    crmProvider: "teamleader",
  },
  {
    id: "recruitee",
    name: "Recruitee",
    description:
      "Keep your lead statuses in sync by automatically importing hiring stages and candidate tags directly from Recruitee.",
    comingSoon: true,
  },
];

function ConnectedBadge({ label = "Connected" }: { label?: string }) {
  return (
    <div className="mt-5 text-sm font-medium px-3 py-2 rounded-md bg-stage-green-soft text-stage-green-ink ring-1 ring-stage-green-line flex items-center justify-center gap-1.5">
      <Check className="size-4" />
      {label}
    </div>
  );
}

function IntegrationCard({
  item,
  connected,
  inProgress,
  onDisconnect,
}: {
  item: IntegrationItem;
  connected?: boolean;
  inProgress?: boolean;
  onDisconnect?: () => void;
}) {
  return (
    <div className="rounded-xl bg-card shadow-xs ring-1 ring-border p-5 flex flex-col">
      <div className="flex items-start justify-between mb-4">
        <div className="size-10 rounded-md bg-muted ring-1 ring-border grid place-items-center text-foreground">
          <IntegrationLogo id={item.id} />
        </div>
        {item.comingSoon && (
          <span className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground px-2 py-0.5 rounded ring-1 ring-border bg-muted/40">
            Coming soon
          </span>
        )}
      </div>
      <div className="flex-1">
        <h3 className="text-base font-semibold">{item.name}</h3>
        <p className="text-sm text-muted-foreground mt-1.5">{item.description}</p>
      </div>
      {item.crmProvider ? (
        <Link
          to="/app/integrations/crm/$provider"
          params={{ provider: item.crmProvider }}
          className={`mt-5 text-sm font-medium px-3 py-2 rounded-md transition-colors ring-1 cursor-pointer text-center flex items-center justify-center gap-1.5 ${
            connected
              ? "bg-stage-green-soft text-stage-green-ink ring-stage-green-line hover:opacity-90"
              : inProgress
                ? "bg-stage-amber-soft text-stage-amber-ink ring-stage-amber-line hover:opacity-90"
                : "bg-primary text-primary-foreground ring-primary hover:opacity-90"
          }`}
        >
          {connected && <Check className="size-4" />}
          {connected ? "Connected" : inProgress ? "Finish setup" : "Connect"}
        </Link>
      ) : item.setupTo && !item.comingSoon ? (
        connected ? (
          item.setupTo === "/app/tracking" ? (
            <Link
              to="/app/tracking"
              search={{ integration: item.id }}
              className="mt-5 text-sm font-medium px-3 py-2 rounded-md bg-stage-green-soft text-stage-green-ink ring-1 ring-stage-green-line hover:opacity-90 cursor-pointer text-center flex items-center justify-center gap-1.5"
            >
              <Check className="size-4" />
              Connected
            </Link>
          ) : (
            <Link
              to={item.setupTo}
              className="mt-5 text-sm font-medium px-3 py-2 rounded-md bg-stage-green-soft text-stage-green-ink ring-1 ring-stage-green-line hover:opacity-90 cursor-pointer text-center flex items-center justify-center gap-1.5"
            >
              <Check className="size-4" />
              Connected
            </Link>
          )
        ) : item.setupTo === "/app/tracking" ? (
          <Link
            to="/app/tracking"
            search={{ integration: item.id }}
            className="mt-5 text-sm font-medium px-3 py-2 rounded-md transition-colors bg-primary text-primary-foreground ring-1 ring-primary hover:opacity-90 cursor-pointer text-center"
          >
            Set up
          </Link>
        ) : (
          <Link
            to={item.setupTo}
            className="mt-5 text-sm font-medium px-3 py-2 rounded-md transition-colors bg-primary text-primary-foreground ring-1 ring-primary hover:opacity-90 cursor-pointer text-center"
          >
            Connect
          </Link>
        )
      ) : connected ? (
        <ConnectedBadge />
      ) : (
        <button
          disabled={item.comingSoon}
          className="mt-5 text-sm font-medium px-3 py-2 rounded-md transition-colors bg-primary text-primary-foreground ring-1 ring-primary hover:opacity-90 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {item.comingSoon ? "Notify me" : "Connect"}
        </button>
      )}
      {onDisconnect && (connected || inProgress) && (
        <button
          type="button"
          onClick={onDisconnect}
          className="mt-2 text-sm font-medium px-3 py-2 rounded-md ring-1 ring-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        >
          Disconnect
        </button>
      )}
    </div>
  );
}

function Grid({
  items,
  connectedIds,
  inProgressIds,
  onDisconnect,
}: {
  items: IntegrationItem[];
  connectedIds: Set<string>;
  inProgressIds?: Set<string>;
  onDisconnect: (item: IntegrationItem) => void;
}) {
  return (
    <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
      {items.map((item) => (
        <IntegrationCard
          key={item.id}
          item={item}
          connected={connectedIds.has(item.id)}
          inProgress={inProgressIds?.has(item.id)}
          onDisconnect={
            item.comingSoon ? undefined : () => onDisconnect(item)
          }
        />
      ))}
    </div>
  );
}

function IntegrationsPage() {
  const location = useLocation();
  const { activeWorkspace } = useAccount();
  const organizationId = activeWorkspace.key;
  const fetchStatuses = useServerFn(getIntegrationStatuses);
  const disconnectGoogle = useServerFn(disconnectGoogleAds);
  const disconnectMeta = useServerFn(disconnectMetaAds);
  const disconnectCrmFn = useServerFn(disconnectCrm);
  const rotateKey = useServerFn(rotateIngestKey);
  const queryClient = useQueryClient();
  const [disconnecting, setDisconnecting] = useState<string | null>(null);

  const onDisconnect = async (item: IntegrationItem) => {
    if (!organizationId || disconnecting) return;
    const incoming = item.setupTo === "/app/tracking";
    const message = incoming
      ? `Disconnect ${item.name}? This replaces the workspace tracking key, so Google Tag Manager, the website snippet, the API and Zapier all stop until you paste the new snippet.`
      : `Disconnect ${item.name}? It stops until you connect it again.`;
    if (!confirm(message)) return;
    setDisconnecting(item.id);
    try {
      if (item.id === "google-ads") await disconnectGoogle({ data: { organizationId } });
      else if (item.id === "meta-ads") await disconnectMeta({ data: { organizationId } });
      else if (item.crmProvider) await disconnectCrmFn({ data: { organizationId, provider: item.crmProvider } });
      else if (incoming) await rotateKey({ data: { organizationId } });
      else return;
      await queryClient.invalidateQueries({ queryKey: ["integration-statuses", organizationId] });
      await queryClient.invalidateQueries({ queryKey: ["crm-connections", organizationId] });
      if (incoming) await queryClient.invalidateQueries({ queryKey: ["ingest-key", organizationId] });
      toast.success(`${item.name} disconnected`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not disconnect");
    } finally {
      setDisconnecting(null);
    }
  };
  const { data: statuses } = useQuery({
    queryKey: ["integration-statuses", organizationId],
    queryFn: () => fetchStatuses({ data: { organizationId } }),
    enabled: !!organizationId,
  });

  // CRM connections live in their own table, so the card's connected state
  // comes from there rather than from the ad-platform statuses.
  const listCrm = useServerFn(listCrmConnections);
  const { data: crmConnections } = useQuery({
    queryKey: ["crm-connections", organizationId],
    queryFn: () => listCrm({ data: { organizationId: organizationId! } }),
    enabled: !!organizationId,
  });

  // Started but not working yet: a URL exists and nothing is flowing. Shown as
  // "Finish setup" rather than "Connect", so the half-done ones are not
  // indistinguishable from the untouched ones.
  const inProgressIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of crmConnections ?? []) if (c.status !== "active") ids.add(c.provider);
    if (statuses?.googleAds === "needs_config") ids.add("google-ads");
    if (statuses?.metaAds === "needs_config") ids.add("meta-ads");
    return ids;
  }, [crmConnections, statuses]);

  const connectedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of crmConnections ?? []) if (c.status === "active") ids.add(c.provider);
    if (statuses?.incomingConnectedIds) {
      for (const id of statuses.incomingConnectedIds) ids.add(id);
    }
    if (statuses?.googleAds === "active") ids.add("google-ads");
    if (statuses?.metaAds === "active") ids.add("meta-ads");
    return ids;
  }, [statuses, crmConnections]);

  if (location.pathname.replace(/\/$/, "") !== "/app/integrations") {
    return <Outlet />;
  }

  return (
    <>
      <PageHeader
        eyebrow="Connections"
        title="Integrations"
        description="Connect Leadlogr to ad platforms, analytics tools, CRMs, and the rest of your marketing stack."
      />

      <Tabs defaultValue="incoming" className="mt-6">
        <TabsList>
          <TabsTrigger value="incoming">Incoming</TabsTrigger>
          <TabsTrigger value="outgoing">Outgoing</TabsTrigger>
          <TabsTrigger value="updating">Updating</TabsTrigger>
        </TabsList>

        <TabsContent value="incoming" className="mt-6">
          <Grid items={incoming} connectedIds={connectedIds} onDisconnect={onDisconnect} />
        </TabsContent>

        <TabsContent value="outgoing" className="mt-6">
          <Grid items={outgoing} connectedIds={connectedIds} inProgressIds={inProgressIds} onDisconnect={onDisconnect} />
        </TabsContent>

        <TabsContent value="updating" className="mt-6">
          <p className="text-sm text-muted-foreground mb-4 max-w-2xl">
            Sync lead status changes back into Leadlogr from your CRM or project management tool, so
            lead lifecycle data stays accurate everywhere.
          </p>
          <Grid items={updating} connectedIds={connectedIds} inProgressIds={inProgressIds} onDisconnect={onDisconnect} />
        </TabsContent>
      </Tabs>
    </>
  );
}
