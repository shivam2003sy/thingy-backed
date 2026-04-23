import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL ?? '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

export const supabase = supabaseUrl && supabaseKey
  ? createClient(supabaseUrl, supabaseKey)
  : null;

// ─── Profile ──────────────────────────────────────────────────────────────────
export async function upsertProfile(profile: {
  id: string;
  username: string;
  fcm_token?: string;
  coins?: number;
  xp?: number;
  level?: number;
  total_wins?: number;
  total_losses?: number;
  win_streak?: number;
  games_played?: number;
}) {
  if (!supabase) return;
  const { error } = await supabase.from('profiles').upsert(profile, { onConflict: 'id' });
  if (error) console.error('[DB] upsertProfile:', error.message);
}

export async function getProfile(userId: string) {
  if (!supabase) return null;
  const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).single();
  if (error) return null;
  return data;
}

// ─── Token economy ─────────────────────────────────────────────────────────────
export async function spendTokens(userId: string, amount: number): Promise<boolean> {
  if (!supabase) return true; // allow in mock mode
  const { data, error } = await supabase.rpc('spend_tokens', { p_user_id: userId, p_amount: amount });
  if (error) { console.error('[DB] spendTokens:', error.message); return false; }
  return data === true;
}

export async function awardTokens(userId: string, amount: number): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.rpc('award_tokens', { p_user_id: userId, p_amount: amount });
  if (error) console.error('[DB] awardTokens:', error.message);
}

// ─── Match persistence ─────────────────────────────────────────────────────────
export async function saveMatchResult(
  matchId: string,
  match: {
    scenario: { id: string; title: string; context: string; battingTeam: string; bowlingTeam: string };
    player1: { userId: string; score: number };
    player2: { userId: string; score: number };
    rounds: Array<{
      ball: number;
      result: { outcome: string; runs: number; isWicket: boolean; commentary: string };
      p1PredictionId: string;
      p2PredictionId: string;
      p1Points: number;
      p2Points: number;
    }>;
  },
) {
  if (!supabase) return;

  const winner =
    match.player1.score > match.player2.score ? match.player1.userId :
    match.player2.score > match.player1.score ? match.player2.userId : null;

  const { error: matchErr } = await supabase.from('matches').insert({
    id: matchId,
    player1_id: match.player1.userId,
    player2_id: match.player2.userId,
    scenario_id: match.scenario.id,
    scenario_title: match.scenario.title,
    scenario_context: match.scenario.context,
    batting_team: match.scenario.battingTeam,
    bowling_team: match.scenario.bowlingTeam,
    player1_score: match.player1.score,
    player2_score: match.player2.score,
    winner_id: winner,
    status: 'finished',
    finished_at: new Date().toISOString(),
  });
  if (matchErr) { console.error('[DB] saveMatch:', matchErr.message); return; }

  const ballRows = match.rounds.map(r => ({
    match_id: matchId, ball_number: r.ball,
    outcome: r.result.outcome, runs: r.result.runs,
    is_wicket: r.result.isWicket, commentary: r.result.commentary,
  }));
  const predRows = match.rounds.flatMap(r => [
    { match_id: matchId, user_id: match.player1.userId, ball_number: r.ball, option_id: r.p1PredictionId, points: r.p1Points },
    { match_id: matchId, user_id: match.player2.userId, ball_number: r.ball, option_id: r.p2PredictionId, points: r.p2Points },
  ]);

  await Promise.all([
    supabase.from('ball_results').insert(ballRows),
    supabase.from('predictions').insert(predRows),
  ]);
}

// ─── Leaderboard ──────────────────────────────────────────────────────────────
export async function getLeaderboard() {
  if (!supabase) return [];
  const { data, error } = await supabase.from('leaderboard').select('*').limit(20);
  if (error) { console.error('[DB] getLeaderboard:', error.message); return []; }
  return data ?? [];
}

// ─── FCM tokens ───────────────────────────────────────────────────────────────
export async function getAllFcmTokens(): Promise<string[]> {
  if (!supabase) return [];
  const { data } = await supabase.from('profiles').select('fcm_token').not('fcm_token', 'is', null);
  return (data ?? []).map((r: any) => r.fcm_token).filter(Boolean);
}

// ─── Ball Rush ────────────────────────────────────────────────────────────────
export async function saveBallRushPrediction(p: {
  matchId: string; overNumber: number; ballNumber: number; userId: string;
  optionId: string; tokensBet: number; correct: boolean; nearMiss: boolean;
  tokensWon: number; streakAtTime: number;
}): Promise<void> {
  if (!supabase) return;
  await supabase.from('ball_rush_predictions').insert({
    match_id: p.matchId, over_number: p.overNumber, ball_number: p.ballNumber,
    user_id: p.userId, option_id: p.optionId, tokens_bet: p.tokensBet,
    correct: p.correct, near_miss: p.nearMiss, tokens_won: p.tokensWon,
    streak_at_time: p.streakAtTime,
  });

  // Upsert session summary (best-effort, no RPC needed)
  await supabase.from('ball_rush_sessions').upsert({
    user_id: p.userId, match_id: p.matchId,
    correct_predictions: p.correct ? 1 : 0,
    total_predictions: 1,
    best_streak: p.streakAtTime,
    tokens_earned: p.tokensWon,
  }, { onConflict: 'user_id,match_id,date' });
}

export async function awardBallRush(userId: string, amount: number, matchId: string): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.rpc('award_ball_rush', {
    p_user_id: userId, p_amount: amount, p_match_id: matchId,
  });
  if (error) console.error('[DB] awardBallRush:', error.message);
}

export async function updateBallRushStreak(userId: string, delta: number): Promise<number | null> {
  if (!supabase) return delta > 0 ? 1 : 0;
  const { data, error } = await supabase.rpc('update_ball_rush_streak', {
    p_user_id: userId, p_delta: delta,
  });
  if (error) { console.error('[DB] updateBallRushStreak:', error.message); return null; }
  return data as number;
}

export async function getBallRushLeaderboard(matchId: string): Promise<any[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('ball_rush_leaderboard_today')
    .select('username, correct_predictions, total_predictions, best_streak, tokens_earned, accuracy_pct')
    .eq('match_id', matchId)
    .limit(10);
  if (error) return [];
  return data ?? [];
}
