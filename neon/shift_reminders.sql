-- Shift reminders: a push notification an hour before each shift (see
-- README, "Shift reminders"). Neon project "Night Shift Calculator", branch
-- production, database neondb, beside app_state. Already applied there; kept
-- here to rebuild it. After applying, refresh the Data API's schema cache.
--
-- Phones never read or write these tables. A signed-in phone calls two
-- functions through the Data API: sync_shift_reminders (its push
-- subscription and its reminders for the next four weeks, worked out on the
-- phone) and stop_shift_reminders. The sender, the "reminders" Neon Function
-- (neon/reminders/index.mjs), reads and updates them as neondb_owner, which
-- bypasses row-level security; it also sends a test notification when a
-- signed-in phone asks it to (at most one a minute: test_sent_at).

CREATE TABLE public.push_subscriptions (
  endpoint text PRIMARY KEY,
  user_id text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  test_sent_at timestamptz,
  -- Only the browsers' own push services, so the sender never posts to an
  -- address a phone made up.
  CONSTRAINT push_subscriptions_endpoint CHECK (
    length(endpoint) <= 1024
    AND endpoint ~ '^https://([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)/'
  ),
  -- The browser's P-256 public key (65 bytes) and auth secret (16 bytes),
  -- base64url.
  CONSTRAINT push_subscriptions_keys CHECK (
    p256dh ~ '^[A-Za-z0-9_-]{86,87}=?$' AND auth ~ '^[A-Za-z0-9_-]{22}(==)?$'
  )
);
CREATE INDEX push_subscriptions_user ON public.push_subscriptions (user_id);

COMMENT ON TABLE public.push_subscriptions IS 'Night Shift Calculator: one row per phone that turned on shift reminders (its Web Push subscription), owned by the signed-in user who turned them on.';

CREATE TABLE public.shift_reminders (
  endpoint text NOT NULL REFERENCES public.push_subscriptions (endpoint) ON DELETE CASCADE,
  fire_at timestamptz NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  body text NOT NULL CHECK (length(body) <= 160),
  sent_at timestamptz,
  PRIMARY KEY (endpoint, fire_at)
);
CREATE INDEX shift_reminders_due ON public.shift_reminders (fire_at) WHERE sent_at IS NULL;

COMMENT ON TABLE public.shift_reminders IS 'Night Shift Calculator: the notifications each phone is waiting for (an hour before each shift), worked out on the phone. sent_at is set as the sender claims one.';

-- Nobody but the owner reaches the tables: no policies, no grants.
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.shift_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shift_reminders FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_subscriptions, public.shift_reminders FROM PUBLIC, anonymous, authenticated;

-- Store this phone's subscription and replace its reminders still to come.
-- p_reminders: [{ "at": ISO time, "title": text, "body": text }], at most
-- 64, each in the next 35 days. A subscription belongs to whoever holds it,
-- so a phone that signs in to another account takes it over. A person keeps
-- at most 10 phones; the longest unused goes first. Returns how many
-- reminders are waiting.
CREATE FUNCTION public.sync_shift_reminders(p_endpoint text, p_p256dh text, p_auth text, p_reminders jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  uid text := auth.user_id();
  n integer;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_reminders) IS DISTINCT FROM 'array' OR jsonb_array_length(p_reminders) > 64 THEN
    RAISE EXCEPTION 'reminders must be a list of at most 64' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.push_subscriptions (endpoint, user_id, p256dh, auth)
  VALUES (p_endpoint, uid, p_p256dh, p_auth)
  ON CONFLICT (endpoint) DO UPDATE
    SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, updated_at = now();

  DELETE FROM public.push_subscriptions
  WHERE endpoint IN (
    SELECT endpoint FROM public.push_subscriptions WHERE user_id = uid
    ORDER BY updated_at DESC OFFSET 10
  );

  DELETE FROM public.shift_reminders WHERE endpoint = p_endpoint AND sent_at IS NULL;
  -- One already sent (the sender claims a minute early) keeps its row.
  INSERT INTO public.shift_reminders (endpoint, fire_at, title, body)
  SELECT p_endpoint, (r ->> 'at')::timestamptz, r ->> 'title', coalesce(r ->> 'body', '')
  FROM jsonb_array_elements(p_reminders) AS r
  WHERE (r ->> 'at')::timestamptz > now()
    AND (r ->> 'at')::timestamptz < now() + interval '35 days'
  ON CONFLICT DO NOTHING;

  SELECT count(*) INTO n FROM public.shift_reminders WHERE endpoint = p_endpoint AND sent_at IS NULL;
  RETURN n;
END;
$$;

-- Turn reminders off on this phone (p_endpoint), or on every phone of the
-- signed-in person (null: deleting the online copy). Only their own.
CREATE FUNCTION public.stop_shift_reminders(p_endpoint text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  DELETE FROM public.push_subscriptions
  WHERE user_id = auth.user_id() AND (p_endpoint IS NULL OR endpoint = p_endpoint);
$$;

REVOKE ALL ON FUNCTION public.sync_shift_reminders(text, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.stop_shift_reminders(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sync_shift_reminders(text, text, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stop_shift_reminders(text) TO authenticated;
