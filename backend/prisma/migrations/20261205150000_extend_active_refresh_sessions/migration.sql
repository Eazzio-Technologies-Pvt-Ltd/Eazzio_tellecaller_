DO $$
BEGIN
  IF to_regclass('public.refresh_tokens') IS NOT NULL THEN
    UPDATE public.refresh_tokens
    SET expires_at = GREATEST(expires_at, CURRENT_TIMESTAMP + INTERVAL '90 days')
    WHERE revoked_at IS NULL;
  END IF;
END
$$;
