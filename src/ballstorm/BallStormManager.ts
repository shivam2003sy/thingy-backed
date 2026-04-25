/**
 * BallStormManager — orchestrates Ball Rush community prediction for live IPL balls.
 *
 * Per-ball lifecycle:
 *  1. cricbuzzScraper emits 'newBall' → resolve previous window, open next
 *  2. Users submit predictions during the 15s window
 *  3. Crowd % broadcast every 2 seconds while window is open
 *  4. When next ball arrives → settle tokens, broadcast results, open new window
 */

import { Server } from 'socket.io';
import { cricbuzzScraper, BallResult, BallOutcome } from '../cricket/cricbuzzScraper';
import { getMatches } from '../cricket/cricketApi';
import {
  saveBallRushPrediction,
  awardBallRush,
  spendTokens,
  updateBallRushStreak,
  getBallRushLeaderboard,
} from '../db/supabase';

const WINDOW_MS      = 15_000; // prediction window duration
const CROWD_UPDATE_MS = 2_000; // how often to push crowd %
const HOUSE_RAKE      = 0.10;  // 10% of token pool goes to house
const EXACT_MULT      = 3.0;   // exact prediction → 3× tokens back
const NEAR_MULT       = 1.5;   // near miss → 1.5× tokens back

// ─── Near-miss pairs ─────────────────────────────────────────────────────────
const NEAR_MISS: Partial<Record<BallOutcome, BallOutcome[]>> = {
  four:    ['six'],
  six:     ['four'],
  dot:     ['wide', 'no_ball', 'single'],
  single:  ['dot', 'double'],
  double:  ['single', 'triple'],
  triple:  ['double', 'four'],
  wide:    ['dot', 'no_ball'],
  no_ball: ['dot', 'wide'],
};

export interface Prediction {
  userId: string;
  username: string;
  optionId: BallOutcome;
  tokensBet: number;
  socketId: string;
}

interface BallRushState {
  matchId: string;
  matchName: string;
  currentOver: number;
  currentBall: number;
  totalOver: string;
  windowOpen: boolean;
  windowClosesAt: number;
  predictions: Map<string, Prediction>;   // userId → prediction
  crowdCounts: Record<string, number>;
  subscribers: Set<string>;               // socket IDs
  team1: BallResult['team1'];
  team2: BallResult['team2'];
  striker: string;
  bowler: string;
  pendingResult: BallResult | null;       // last known ball result, ready to settle
}

export class BallStormManager {
  private io: Server;
  private states = new Map<string, BallRushState>();
  private crowdTimers = new Map<string, ReturnType<typeof setInterval>>();

  constructor(io: Server) {
    this.io = io;
    cricbuzzScraper.on('newBall', (ball: BallResult) => this.onNewBall(ball));
  }

  start() {
    cricbuzzScraper.start();
  }

  stop() {
    cricbuzzScraper.stop();
    this.crowdTimers.forEach(t => clearInterval(t));
  }

  // ─── Subscribe / Unsubscribe ────────────────────────────────────────────────

  subscribe(matchId: string, socketId: string) {
    const state = this.states.get(matchId);
    if (!state) return false;
    state.subscribers.add(socketId);

    // Send current state immediately
    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) return false;

    if (state.windowOpen) {
      socket.emit('ballRushWindow', this.buildWindowPayload(state));
      socket.emit('ballRushCrowdUpdate', this.buildCrowdPayload(state));
    }
    return true;
  }

  unsubscribe(matchId: string, socketId: string) {
    this.states.get(matchId)?.subscribers.delete(socketId);
  }

  unsubscribeAll(socketId: string) {
    this.states.forEach(s => s.subscribers.delete(socketId));
  }

  async getLiveMatches() {
    const live = Array.from(this.states.values()).map(s => ({
      matchId:       s.matchId,
      matchName:     s.matchName,
      team1:         s.team1,
      team2:         s.team2,
      windowOpen:    s.windowOpen,
      windowClosesAt: s.windowClosesAt,
      upcoming:      false as boolean,
      startsAt:      null as number | null,
    }));

    if (live.length === 0) {
      const next = await this.getNextUpcomingMatch();
      if (next) {
        live.push({
          matchId:   next.id,
          matchName: next.name,
          team1: {
            name:      next.teamInfo?.[0]?.name      ?? next.teams?.[0] ?? 'Team 1',
            shortName: next.teamInfo?.[0]?.shortname ?? (next.teams?.[0]?.slice(0, 3) ?? 'T1'),
            score: '−', overs: '−',
          },
          team2: {
            name:      next.teamInfo?.[1]?.name      ?? next.teams?.[1] ?? 'Team 2',
            shortName: next.teamInfo?.[1]?.shortname ?? (next.teams?.[1]?.slice(0, 3) ?? 'T2'),
            score: '−', overs: '−',
          },
          windowOpen:    false,
          windowClosesAt: 0,
          upcoming:      true,
          startsAt:      next.dateTimeGMT ? new Date(next.dateTimeGMT).getTime() : null,
        });
      }
    }
    return live;
  }

  private async getNextUpcomingMatch() {
    try {
      const matches = await getMatches();
      const upcoming = matches
        .filter((m: any) => m.ms === 'fixture' && m.dateTimeGMT)
        .sort((a: any, b: any) => new Date(a.dateTimeGMT).getTime() - new Date(b.dateTimeGMT).getTime());
      return (upcoming[0] as any) ?? null;
    } catch {
      return null;
    }
  }

  // ─── Prediction submission ──────────────────────────────────────────────────

  async submitPrediction(
    matchId: string,
    userId: string,
    username: string,
    optionId: BallOutcome,
    tokensBet: number,
    socketId: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const state = this.states.get(matchId);
    if (!state)         return { ok: false, error: 'Match not found' };
    if (!state.windowOpen) return { ok: false, error: 'Prediction window is closed' };
    if (Date.now() > state.windowClosesAt) return { ok: false, error: 'Window expired' };
    if (state.predictions.has(userId))  return { ok: false, error: 'Already predicted this ball' };

    const clampedBet = Math.max(5, Math.min(50, tokensBet));

    const spent = await spendTokens(userId, clampedBet);
    if (!spent) return { ok: false, error: 'Insufficient tokens' };

    state.predictions.set(userId, { userId, username, optionId, tokensBet: clampedBet, socketId });

    // Update crowd counts
    state.crowdCounts[optionId] = (state.crowdCounts[optionId] ?? 0) + 1;

    return { ok: true };
  }

  // ─── Core event handler ─────────────────────────────────────────────────────

  private async onNewBall(ball: BallResult) {
    let state = this.states.get(ball.matchId);

    if (state) {
      // Settle the previous window's predictions using this ball as the result
      if (state.pendingResult && state.predictions.size > 0) {
        await this.settlePredictions(state, state.pendingResult);
      }
      // Broadcast the ball result to all subscribers
      this.broadcastToMatch(ball.matchId, 'ballRushResult', {
        matchId: ball.matchId,
        outcome: ball.outcome,
        runs: ball.runs,
        isWicket: ball.isWicket,
        isExtra: ball.isExtra,
        commentary: ball.commentary,
        over: ball.totalOver,
        team1: ball.team1,
        team2: ball.team2,
      });
    } else {
      // First ball seen for this match — create state
      state = {
        matchId: ball.matchId,
        matchName: ball.matchName,
        currentOver: ball.over,
        currentBall: ball.ball,
        totalOver: ball.totalOver,
        windowOpen: false,
        windowClosesAt: 0,
        predictions: new Map(),
        crowdCounts: {},
        subscribers: new Set(),
        team1: ball.team1,
        team2: ball.team2,
        striker: ball.striker,
        bowler: ball.bowler,
        pendingResult: null,
      };
      this.states.set(ball.matchId, state);
    }

    // Update state with latest ball info (for next round's settle)
    state.pendingResult    = ball;
    state.currentOver      = ball.over;
    state.currentBall      = ball.ball;
    state.totalOver        = ball.totalOver;
    state.team1            = ball.team1;
    state.team2            = ball.team2;
    state.striker          = ball.striker;
    state.bowler           = ball.bowler;

    // Open prediction window for the NEXT ball
    this.openWindow(state);
  }

  private openWindow(state: BallRushState) {
    state.windowOpen      = true;
    state.windowClosesAt  = Date.now() + WINDOW_MS;
    state.predictions     = new Map();
    state.crowdCounts     = {};

    this.broadcastToMatch(state.matchId, 'ballRushWindow', this.buildWindowPayload(state));

    // Start crowd update timer
    const existing = this.crowdTimers.get(state.matchId);
    if (existing) clearInterval(existing);

    const timer = setInterval(() => {
      if (!state.windowOpen) { clearInterval(timer); return; }
      this.broadcastToMatch(state.matchId, 'ballRushCrowdUpdate', this.buildCrowdPayload(state));
    }, CROWD_UPDATE_MS);
    this.crowdTimers.set(state.matchId, timer);

    // Auto-close after window expires (if no new ball arrives)
    setTimeout(() => {
      if (state.windowOpen) {
        state.windowOpen = false;
        const ct = this.crowdTimers.get(state.matchId);
        if (ct) clearInterval(ct);
        this.broadcastToMatch(state.matchId, 'ballRushWindowClosed', { matchId: state.matchId });
      }
    }, WINDOW_MS + 1_000);
  }

  // ─── Token settlement ───────────────────────────────────────────────────────

  private async settlePredictions(state: BallRushState, ball: BallResult) {
    const actual = ball.outcome;
    const results: Array<{
      socketId: string; userId: string; correct: boolean; nearMiss: boolean; tokensWon: number;
    }> = [];

    const totalPool = Array.from(state.predictions.values()).reduce((s, p) => s + p.tokensBet, 0);
    const houseRake = Math.floor(totalPool * HOUSE_RAKE);

    for (const [userId, pred] of state.predictions) {
      const isExact   = pred.optionId === actual;
      const isNear    = !isExact && (NEAR_MISS[pred.optionId]?.includes(actual) ?? false);
      const mult      = isExact ? EXACT_MULT : isNear ? NEAR_MULT : 0;
      const tokensWon = Math.floor(pred.tokensBet * mult);

      if (tokensWon > 0) {
        await awardBallRush(userId, tokensWon, state.matchId);
      }

      // Persist prediction
      const streakDelta = isExact ? 1 : 0;
      const newStreak   = await updateBallRushStreak(userId, streakDelta);

      // 3× streak bonus: +50% on exact wins
      const finalWon = isExact && (newStreak ?? 0) >= 3
        ? Math.floor(tokensWon * 1.5)
        : tokensWon;

      if (isExact && (newStreak ?? 0) >= 3 && tokensWon > 0) {
        await awardBallRush(userId, finalWon - tokensWon, state.matchId); // bonus only
      }

      await saveBallRushPrediction({
        matchId: state.matchId,
        overNumber: state.currentOver,
        ballNumber: state.currentBall,
        userId,
        optionId: pred.optionId,
        tokensBet: pred.tokensBet,
        correct: isExact,
        nearMiss: isNear,
        tokensWon: finalWon,
        streakAtTime: newStreak ?? 0,
      });

      results.push({
        socketId: pred.socketId,
        userId,
        correct: isExact,
        nearMiss: isNear,
        tokensWon: finalWon,
      });
    }

    // Send individual results to each socket
    for (const r of results) {
      const socket = this.io.sockets.sockets.get(r.socketId);
      socket?.emit('ballRushUserResult', {
        matchId: state.matchId,
        outcome: actual,
        correct: r.correct,
        nearMiss: r.nearMiss,
        tokensWon: r.tokensWon,
      });
    }

    // Broadcast leaderboard update
    const leaders = await getBallRushLeaderboard(state.matchId);
    this.broadcastToMatch(state.matchId, 'ballRushLeaderboard', { matchId: state.matchId, leaders });
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  private broadcastToMatch(matchId: string, event: string, data: any) {
    const state = this.states.get(matchId);
    if (!state) return;
    state.subscribers.forEach(sid => {
      this.io.sockets.sockets.get(sid)?.emit(event, data);
    });
  }

  private buildWindowPayload(state: BallRushState) {
    return {
      matchId:      state.matchId,
      matchName:    state.matchName,
      over:         state.currentOver,
      ball:         state.currentBall,
      totalOver:    state.totalOver,
      closesAt:     state.windowClosesAt,
      team1:        state.team1,
      team2:        state.team2,
      striker:      state.striker,
      bowler:       state.bowler,
      crowdSnapshot: this.buildCrowdPayload(state),
    };
  }

  private buildCrowdPayload(state: BallRushState) {
    const total = Object.values(state.crowdCounts).reduce((s, n) => s + n, 0);
    const percentages: Record<string, number> = {};
    for (const [k, v] of Object.entries(state.crowdCounts)) {
      percentages[k] = total > 0 ? Math.round((v / total) * 100) : 0;
    }
    return { matchId: state.matchId, counts: state.crowdCounts, total, percentages };
  }
}
