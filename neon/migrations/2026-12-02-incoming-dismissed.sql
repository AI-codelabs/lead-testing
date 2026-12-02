-- Remember when an incoming install was disconnected.
-- A card counts as connected only if a lead arrived after this timestamp,
-- so disconnect puts it back on Set up instead of leaving it green forever.
ALTER TABLE public.organization_settings
  ADD COLUMN IF NOT EXISTS incoming_dismissed jsonb NOT NULL DEFAULT '{}'::jsonb;
