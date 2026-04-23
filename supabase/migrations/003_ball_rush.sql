-- Ball Rush: community live ball prediction tables

-- Add streak column to profiles
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS ball_rush_streak INTEGER NOT NULL DEFAULT 0;

-- Per-ball prediction records
CREATE TABLE IF NOT EXISTS ball_rush_predictions (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id        TEXT        NOT NULL,
  over_number     INTEGER     NOT NULL,
  ball_number     INTEGER     NOT NULL,
  user_id         UUID        REFERENCES profiles(id) ON DELETE CASCADE,
  option_id       TEXT        NOT NULL,
  tokens_bet      INTEGER     NOT NULL,
  correct         BOOLEAN     NOT NULL DEFAULT FALSE,
  near_miss       BOOLEAN     NOT NULL DEFAULT FALSE,
  tokens_won      INTEGER     NOT NULL DEFAULT 0,
  streak_at_time  INTEGER     NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_brp_user    ON ball_rush_predictions(user_id);
CREATE INDEX IF NOT EXISTS idx_brp_match   ON ball_rush_predictions(match_id);
CREATE INDEX IF NOT EXISTS idx_brp_created ON ball_rush_predictions(created_at DESC);

-- Per-match session summary (upserted after each ball)
CREATE TABLE IF NOT EXISTS ball_rush_sessions (
  id                   UUID  PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID  REFERENCES profiles(id) ON DELETE CASCADE,
  match_id             TEXT  NOT NULL,
  correct_predictions  INTEGER NOT NULL DEFAULT 0,
  total_predictions    INTEGER NOT NULL DEFAULT 0,
  best_streak          INTEGER NOT NULL DEFAULT 0,
  tokens_earned        INTEGER NOT NULL DEFAULT 0,
  date                 DATE    NOT NULL DEFAULT CURRENT_DATE,
  UNIQUE(user_id, match_id, date)
);

CREATE INDEX IF NOT EXISTS idx_brs_user  ON ball_rush_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_brs_match ON ball_rush_sessions(match_id, tokens_earned DESC);

-- ─── RPC: award_ball_rush ─────────────────────────────────────────────────────
-- Adds tokens to user and logs the transaction
CREATE OR REPLACE FUNCTION award_ball_rush(
  p_user_id  UUID,
  p_amount   INTEGER,
  p_match_id TEXT
) RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE profiles SET tokens = tokens + p_amount, updated_at = NOW()
  WHERE id = p_user_id;

  INSERT INTO token_transactions(user_id, amount, type, reference)
  VALUES (p_user_id, p_amount, 'ball_rush_win', p_match_id);
END;
$$;

-- ─── RPC: update_ball_rush_streak ─────────────────────────────────────────────
-- delta = 1 for correct, 0 resets streak; returns new streak value
CREATE OR REPLACE FUNCTION update_ball_rush_streak(
  p_user_id UUID,
  p_delta   INTEGER  -- 1 = increment, 0 = reset to 0
) RETURNS INTEGER
LANGUAGE plpgsql
AS $$
DECLARE
  new_streak INTEGER;
BEGIN
  IF p_delta > 0 THEN
    UPDATE profiles
    SET ball_rush_streak = ball_rush_streak + 1, updated_at = NOW()
    WHERE id = p_user_id
    RETURNING ball_rush_streak INTO new_streak;
  ELSE
    UPDATE profiles
    SET ball_rush_streak = 0, updated_at = NOW()
    WHERE id = p_user_id
    RETURNING ball_rush_streak INTO new_streak;
  END IF;
  RETURN COALESCE(new_streak, 0);
END;
$$;

-- ─── View: ball_rush_leaderboard_today ────────────────────────────────────────
CREATE OR REPLACE VIEW ball_rush_leaderboard_today AS
SELECT
  s.user_id,
  p.username,
  s.match_id,
  s.correct_predictions,
  s.total_predictions,
  s.best_streak,
  s.tokens_earned,
  CASE WHEN s.total_predictions > 0
    THEN ROUND(s.correct_predictions::NUMERIC / s.total_predictions * 100)
    ELSE 0
  END AS accuracy_pct
FROM ball_rush_sessions s
JOIN profiles p ON p.id = s.user_id
WHERE s.date = CURRENT_DATE
ORDER BY s.tokens_earned DESC, s.correct_predictions DESC;
