-- Contacted is no longer a pipeline stage. Those leads had not been
-- qualified, so they fold back into New. The enum value stays: a writer
-- that still sends it is mapped to New in the application.
UPDATE public.leads
   SET stage = 'new'
 WHERE stage = 'contacted';
