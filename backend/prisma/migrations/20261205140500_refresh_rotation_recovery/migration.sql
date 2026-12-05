ALTER TABLE refresh_tokens
  ADD COLUMN IF NOT EXISTS replacement_session_encrypted TEXT;
