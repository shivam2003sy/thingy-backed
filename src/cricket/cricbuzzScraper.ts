/**
 * CricAPI poller — replaces the old Cricbuzz scraper.
 *
 * Polls /currentMatches every 10 s and emits a 'newBall' event whenever
 * the overs counter advances for a live IPL/India match.
 *
 * Strategy:
 *  1. Fetch live matches from CricAPI (already filtered to IPL/India)
 *  2. For each match, compare current overs to last known overs
 *  3. If overs advanced → infer ball outcome from run/wicket delta → emit 'newBall'
 *  4. Falls back to mock if no live matches or API is unreachable
 *
 * BallResult interface is unchanged — BallStormManager needs no edits.
 */

import axios from 'axios';
import { EventEmitter } from 'events';

const BASE = 'https://api.cricapi.com/v1';
const KEY  = process.env.CRICKET_API_KEY;
const POLL_MS = 10_000; // poll every 10 s (fast enough to catch each ball)

// ─── Public types (consumed by BallStormManager) ─────────────────────────────

export type BallOutcome = 'dot' | 'single' | 'double' | 'triple' | 'four' | 'six' | 'wicket' | 'wide' | 'no_ball';

export interface BallResult {
  matchId: string;
  matchName: string;
  over: number;
  ball: number;
  totalOver: string;         // e.g. "14.3"
  outcome: BallOutcome;
  runs: number;
  isWicket: boolean;
  isExtra: boolean;
  extraType?: 'wide' | 'no_ball';
  commentary: string;
  team1: { name: string; shortName: string; score: string; overs: string };
  team2: { name: string; shortName: string; score: string; overs: string };
  striker: string;
  bowler: string;
  requiredRR?: number;
  currentRR?: number;
}

// ─── Internal state per match ─────────────────────────────────────────────────

interface MatchState {
  lastOvers: number;   // last known overs as float, e.g. 12.3
  lastRuns: number;    // last known total runs by batting team
  lastWkts: number;    // last known wickets
}

// ─── Commentary templates ─────────────────────────────────────────────────────

const COMMENTS: Record<BallOutcome, string[]> = {
  six:     ['SIX!! Cleared the boundary with ease!', 'MAXIMUM! Huge hit into the stands!', 'SIX! Picked up from outside off and launched!'],
  four:    ['FOUR! Cracked through the covers!', 'BOUNDARY! Beaten the fielder all ends up!', 'FOUR! Raced away to the fence!'],
  wicket:  ['OUT! Big wicket falls!', 'WICKET! The fielding side are ecstatic!', 'DISMISSED! Walk of shame begins.'],
  dot:     ['Dot ball. Good tight delivery.', 'Beaten outside off. Dot.', 'Defended back down the pitch.'],
  single:  ['Pushed to the off-side, easy single.', 'Worked away, they jog through for one.', 'Single taken, strike rotated.'],
  double:  ['Two runs! Good running between the wickets.', 'Pushed into the gap, comes back for two.'],
  triple:  ['Three runs! Excellent running!', 'Misfield in the outfield — three taken!'],
  wide:    ['Wide! Down the leg side. Free hit coming up!', 'Wide called. Strayed too far outside off.'],
  no_ball: ['No ball! Front foot transgression. Free hit!', 'No ball called — danger delivery coming.'],
};

function comment(outcome: BallOutcome, runs: number): string {
  const pool = COMMENTS[outcome];
  return pool[Math.floor(Math.random() * pool.length)];
}

function inferOutcome(runDelta: number, wktDelta: number): { outcome: BallOutcome; runs: number; isWicket: boolean; isExtra: boolean } {
  if (wktDelta > 0) return { outcome: 'wicket', runs: 0, isWicket: true, isExtra: false };
  if (runDelta === 6) return { outcome: 'six',    runs: 6, isWicket: false, isExtra: false };
  if (runDelta === 4) return { outcome: 'four',   runs: 4, isWicket: false, isExtra: false };
  if (runDelta === 3) return { outcome: 'triple', runs: 3, isWicket: false, isExtra: false };
  if (runDelta === 2) return { outcome: 'double', runs: 2, isWicket: false, isExtra: false };
  if (runDelta === 1) return { outcome: 'single', runs: 1, isWicket: false, isExtra: false };
  return { outcome: 'dot', runs: 0, isWicket: false, isExtra: false };
}

// ─── Mock ball pool ───────────────────────────────────────────────────────────

const MOCK_BALLS: Array<{ outcome: BallOutcome; runs: number }> = [
  { outcome: 'six',    runs: 6 }, { outcome: 'four',   runs: 4 },
  { outcome: 'dot',    runs: 0 }, { outcome: 'single', runs: 1 },
  { outcome: 'wicket', runs: 0 }, { outcome: 'wide',   runs: 1 },
  { outcome: 'four',   runs: 4 }, { outcome: 'single', runs: 1 },
  { outcome: 'dot',    runs: 0 }, { outcome: 'six',    runs: 6 },
  { outcome: 'double', runs: 2 }, { outcome: 'dot',    runs: 0 },
];

// ─── Poller ───────────────────────────────────────────────────────────────────

export class CricbuzzScraper extends EventEmitter {
  private states    = new Map<string, MatchState>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private mockTimer: ReturnType<typeof setInterval> | null = null;
  private useMock   = false;
  private mockIdx   = 0;
  private mockOver  = 14;
  private mockBall  = 0;
  private mockScore = { runs: 98, wkts: 2 };

  start() {
    console.log('[CricAPI] Ball poller starting...');
    this.poll();
    this.pollTimer = setInterval(() => this.poll(), POLL_MS);
  }

  stop() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.mockTimer) clearInterval(this.mockTimer);
  }

  // Return all currently tracked matches (for BallStormManager.getLiveMatches)
  getTrackedMatchIds(): string[] {
    return [...this.states.keys()];
  }

  private async poll() {
    if (!KEY) {
      if (!this.useMock) this.startMock();
      return;
    }

    try {
      const { data } = await axios.get(`${BASE}/currentMatches`, {
        params: { apikey: KEY, offset: 0 },
        timeout: 8_000,
      });

      const live: any[] = (data.data ?? []).filter(
        (m: any) => m.matchStarted && !m.matchEnded && this.isIplOrIndia(m),
      );

      if (live.length === 0) {
        if (!this.useMock) {
          console.log('[CricAPI] No live IPL/India matches — switching to mock');
          this.startMock();
        }
        return;
      }

      if (this.useMock) this.stopMock();

      for (const m of live) {
        this.processMatch(m);
      }
    } catch (err: any) {
      if (!this.useMock) {
        console.log('[CricAPI] Poll failed, switching to mock:', err.message);
        this.startMock();
      }
    }
  }

  private processMatch(m: any) {
    const id   = m.id as string;
    const name = m.name as string;

    // Batting team is the one still playing (last score entry)
    const scores: any[] = m.score ?? [];
    if (scores.length === 0) return;

    const batting = scores[scores.length - 1];
    const currentOvers = batting.o   as number;
    const currentRuns  = batting.r   as number;
    const currentWkts  = batting.w   as number;

    const prev = this.states.get(id);

    if (!prev) {
      // First time we see this match — seed state, don't emit
      this.states.set(id, { lastOvers: currentOvers, lastRuns: currentRuns, lastWkts: currentWkts });
      return;
    }

    // Detect a new ball: overs counter must have advanced
    if (currentOvers <= prev.lastOvers) return;

    const runDelta = Math.max(0, currentRuns - prev.lastRuns);
    const wktDelta = Math.max(0, currentWkts - prev.lastWkts);
    const { outcome, runs, isWicket, isExtra } = inferOutcome(runDelta, wktDelta);

    const overInt  = Math.floor(currentOvers);
    const ballInt  = Math.round((currentOvers % 1) * 10);
    const overStr  = `${overInt}.${ballInt}`;

    // Build team info from teamInfo array
    const t1 = m.teamInfo?.[0] ?? {};
    const t2 = m.teamInfo?.[1] ?? {};
    const s0 = scores[0] ?? {};
    const s1 = scores[1] ?? {};

    const team1 = {
      name:      t1.name      ?? m.teams?.[0] ?? 'Team 1',
      shortName: t1.shortname ?? 'T1',
      score:     s0.r != null ? `${s0.r}/${s0.w ?? 0}` : '−',
      overs:     s0.o != null ? String(s0.o) : '0.0',
    };
    const team2 = {
      name:      t2.name      ?? m.teams?.[1] ?? 'Team 2',
      shortName: t2.shortname ?? 'T2',
      score:     s1.r != null ? `${s1.r}/${s1.w ?? 0}` : '−',
      overs:     s1.o != null ? String(s1.o) : '0.0',
    };

    const result: BallResult = {
      matchId:   id,
      matchName: name,
      over:      overInt,
      ball:      ballInt,
      totalOver: overStr,
      outcome,
      runs,
      isWicket,
      isExtra,
      extraType: undefined,
      commentary: comment(outcome, runs),
      team1,
      team2,
      striker: '',
      bowler:  '',
    };

    this.states.set(id, { lastOvers: currentOvers, lastRuns: currentRuns, lastWkts: currentWkts });

    console.log(`[CricAPI] Ball: ${name} ${overStr} → ${outcome} (+${runs})`);
    this.emit('newBall', result);
  }

  private isIplOrIndia(m: any): boolean {
    const haystack = [m.name ?? '', ...(m.teams ?? [])].join(' ').toLowerCase();
    return (
      haystack.includes('indian premier league') ||
      haystack.includes('ipl') ||
      haystack.includes('india')
    );
  }

  // ── Mock mode ──────────────────────────────────────────────────────────────
  private startMock() {
    if (this.useMock) return;
    this.useMock = true;
    console.log('[CricAPI] Mock ball emitter active (20s interval)');

    this.mockTimer = setInterval(() => {
      this.mockBall++;
      if (this.mockBall > 6) { this.mockBall = 1; this.mockOver++; }

      const b = MOCK_BALLS[this.mockIdx % MOCK_BALLS.length];
      this.mockIdx++;

      if (b.outcome !== 'wicket') this.mockScore.runs += b.runs;
      else                        this.mockScore.wkts++;

      const overStr = `${this.mockOver}.${this.mockBall}`;
      const isWicket = b.outcome === 'wicket';
      const isExtra  = b.outcome === 'wide' || b.outcome === 'no_ball';

      const result: BallResult = {
        matchId:    'mock_ipl_001',
        matchName:  'CSK vs MI · IPL 2026',
        over:       this.mockOver,
        ball:       this.mockBall,
        totalOver:  overStr,
        outcome:    b.outcome,
        runs:       b.runs,
        isWicket,
        isExtra,
        extraType:  b.outcome === 'wide' ? 'wide' : b.outcome === 'no_ball' ? 'no_ball' : undefined,
        commentary: comment(b.outcome, b.runs),
        team1: { name: 'Chennai Super Kings', shortName: 'CSK', score: `${this.mockScore.runs}/${this.mockScore.wkts}`, overs: overStr },
        team2: { name: 'Mumbai Indians',      shortName: 'MI',  score: '189/4', overs: '20.0' },
        striker: 'MS Dhoni',
        bowler:  'J Bumrah',
        requiredRR: 12.4,
        currentRR:  parseFloat((this.mockScore.runs / (this.mockOver + this.mockBall / 6)).toFixed(2)),
      };

      // suppress per-ball mock log — only shown in dev via DEBUG=cricket
      if (process.env.DEBUG === 'cricket') console.log(`[CricAPI Mock] Ball ${overStr} → ${b.outcome}`);
      this.emit('newBall', result);
    }, 20_000);
  }

  private stopMock() {
    if (!this.useMock) return;
    this.useMock = false;
    if (this.mockTimer) { clearInterval(this.mockTimer); this.mockTimer = null; }
    console.log('[CricAPI] Live match found — mock stopped');
  }
}

export const cricbuzzScraper = new CricbuzzScraper();
