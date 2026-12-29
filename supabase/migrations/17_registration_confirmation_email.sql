-- ============================================================
-- Migration 17: Registration confirmation email tracking
-- Run in Supabase SQL Editor
-- ============================================================

-- Defaults to false so every member registered before this feature existed
-- also shows up as "pending" — admins can review and manually send to them too.
ALTER TABLE members ADD COLUMN IF NOT EXISTS confirmation_email_sent    BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE members ADD COLUMN IF NOT EXISTS confirmation_email_sent_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_members_confirmation_email_sent ON members(confirmation_email_sent);
