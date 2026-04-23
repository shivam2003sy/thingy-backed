-- ============================================================
-- Migration 002: Token economy + auth + FCM + contest history
-- ============================================================

-- Add fcm_token to profiles
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS fcm_token TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS tokens INTEGER NOT NULL DEFAULT 1000;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS google_id TEXT UNIQUE;

-- Community contest entries
CREATE TABLE IF NOT EXISTS contest_entries (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contest_id  TEXT NOT NULL,
  user_id     UUID NOT NULL REFERENCES profiles(id),
  option_id   TEXT NOT NULL,
  tokens_bet  INTEGER NOT NULL,
  tokens_won  INTEGER DEFAULT 0,
  resolved    BOOLEAN DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_contest_entries_user ON contest_entries(user_id);
CREATE INDEX IF NOT EXISTS idx_contest_entries_contest ON contest_entries(contest_id);

-- Token transactions log
CREATE TABLE IF NOT EXISTS token_transactions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES profiles(id),
  amount      INTEGER NOT NULL,  -- positive = credit, negative = debit
  type        TEXT NOT NULL,     -- 'signup_bonus', 'match_win', 'contest_win', 'entry_fee', 'refund'
  reference   TEXT,              -- match_id or contest_id
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_token_tx_user ON token_transactions(user_id);

-- RPC: spend tokens atomically
CREATE OR REPLACE FUNCTION spend_tokens(p_user_id UUID, p_amount INTEGER)
RETURNS BOOLEAN AS $$
DECLARE
  current_tokens INTEGER;
BEGIN
  SELECT tokens INTO current_tokens FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF current_tokens < p_amount THEN RETURN FALSE; END IF;
  UPDATE profiles SET tokens = tokens - p_amount WHERE id = p_user_id;
  INSERT INTO token_transactions(user_id, amount, type) VALUES (p_user_id, -p_amount, 'entry_fee');
  RETURN TRUE;
END;
$$ LANGUAGE plpgsql;

-- RPC: award tokens
CREATE OR REPLACE FUNCTION award_tokens(p_user_id UUID, p_amount INTEGER)
RETURNS VOID AS $$
BEGIN
  UPDATE profiles SET tokens = tokens + p_amount WHERE id = p_user_id;
  INSERT INTO token_transactions(user_id, amount, type) VALUES (p_user_id, p_amount, 'award');
END;
$$ LANGUAGE plpgsql;

-- New user signup bonus (call after creating profile)
CREATE OR REPLACE FUNCTION grant_signup_bonus(p_user_id UUID)
RETURNS VOID AS $$
BEGIN
  UPDATE profiles SET tokens = tokens + 1000 WHERE id = p_user_id;
  INSERT INTO token_transactions(user_id, amount, type) VALUES (p_user_id, 1000, 'signup_bonus');
END;
$$ LANGUAGE plpgsql;
