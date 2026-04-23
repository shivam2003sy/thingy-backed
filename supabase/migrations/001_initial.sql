-- ============================================================
-- Thingy Cricket Prediction Game — Database Schema
-- ============================================================

-- Player profiles (linked to Supabase auth or guest UUID)
CREATE TABLE IF NOT EXISTS profiles (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username     TEXT NOT NULL,
  coins        INTEGER NOT NULL DEFAULT 100,
  level        INTEGER NOT NULL DEFAULT 1,
  xp           INTEGER NOT NULL DEFAULT 0,
  total_wins   INTEGER NOT NULL DEFAULT 0,
  total_losses INTEGER NOT NULL DEFAULT 0,
  win_streak   INTEGER NOT NULL DEFAULT 0,
  games_played INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Completed matches
CREATE TABLE IF NOT EXISTS matches (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player1_id       UUID NOT NULL REFERENCES profiles(id),
  player2_id       UUID NOT NULL REFERENCES profiles(id),
  scenario_id      TEXT NOT NULL,
  scenario_title   TEXT NOT NULL,
  scenario_context TEXT NOT NULL,
  batting_team     TEXT NOT NULL,
  bowling_team     TEXT NOT NULL,
  player1_score    INTEGER NOT NULL DEFAULT 0,
  player2_score    INTEGER NOT NULL DEFAULT 0,
  winner_id        UUID REFERENCES profiles(id),
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'finished')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at      TIMESTAMPTZ
);

-- Per-ball predictions
CREATE TABLE IF NOT EXISTS predictions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id     UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id      UUID NOT NULL REFERENCES profiles(id),
  ball_number  INTEGER NOT NULL CHECK (ball_number BETWEEN 1 AND 6),
  option_id    TEXT NOT NULL,
  points       INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Per-ball results
CREATE TABLE IF NOT EXISTS ball_results (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id    UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  ball_number INTEGER NOT NULL CHECK (ball_number BETWEEN 1 AND 6),
  outcome     TEXT NOT NULL,
  runs        INTEGER NOT NULL,
  is_wicket   BOOLEAN NOT NULL DEFAULT FALSE,
  commentary  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Leaderboard view (top 100 by wins)
CREATE OR REPLACE VIEW leaderboard AS
  SELECT
    id,
    username,
    total_wins,
    games_played,
    win_streak,
    coins,
    level,
    ROUND(
      CASE WHEN games_played > 0
        THEN total_wins::NUMERIC / games_played * 100
        ELSE 0
      END, 1
    ) AS win_rate
  FROM profiles
  ORDER BY total_wins DESC, win_streak DESC
  LIMIT 100;

-- Auto-update updated_at
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS profiles_updated_at ON profiles;
CREATE TRIGGER profiles_updated_at
  BEFORE UPDATE ON profiles
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Indexes
CREATE INDEX IF NOT EXISTS idx_matches_player1 ON matches(player1_id);
CREATE INDEX IF NOT EXISTS idx_matches_player2 ON matches(player2_id);
CREATE INDEX IF NOT EXISTS idx_predictions_match ON predictions(match_id);
CREATE INDEX IF NOT EXISTS idx_ball_results_match ON ball_results(match_id);
