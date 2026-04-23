/**
 * Cricbuzz scraper — polls live IPL match commentary every 5 seconds.
 * Detects new ball deliveries and emits events to BallStormManager.
 *
 * Strategy:
 *  1. Fetch https://www.cricbuzz.com/cricket-match/live-matches → get live match IDs
 *  2. For each live IPL match, fetch the commentary JSON feed
 *  3. Compare last known ball vs current ball → emit 'newBall' when changed
 */

import axios from 'axios';
import { load } from 'cheerio';
import { EventEmitter } from 'events';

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

export type BallOutcome = 'dot' | 'single' | 'double' | 'triple' | 'four' | 'six' | 'wicket' | 'wide' | 'no_ball';

interface LiveMatchInfo {
  id: string;
  name: string;
  cbId: string; // cricbuzz numeric ID
}

interface MatchState {
  matchId: string;
  matchName: string;
  lastOver: string; // "14.3"
  team1: { name: string; shortName: string; score: string; overs: string };
  team2: { name: string; shortName: string; score: string; overs: string };
}

const CRICBUZZ_BASE = 'https://www.cricbuzz.com';
const POLL_MS = 5_000;
const IPL_KEYWORDS = ['ipl', 'indian premier league', 'csk', 'mi ', 'rcb', 'kkr', 'srh', 'dc ', 'pbks', 'rr ', 'gt ', 'lsg'];

// Mock ball results for dev/testing when Cricbuzz is unreachable
const MOCK_OUTCOMES: Array<{ outcome: BallOutcome; runs: number; isWicket: boolean; commentary: string }> = [
  { outcome: 'six',    runs: 6, isWicket: false, commentary: 'Bumrah to Kohli, SIX! Flat-batted over mid-on, sails into the crowd!' },
  { outcome: 'four',   runs: 4, isWicket: false, commentary: 'Bumrah to Kohli, FOUR! Driven hard through the covers!' },
  { outcome: 'dot',    runs: 0, isWicket: false, commentary: 'Bumrah to Kohli, dot ball. Beaten outside off stump.' },
  { outcome: 'single', runs: 1, isWicket: false, commentary: 'Bumrah to Rohit, worked to mid-wicket, quick single taken.' },
  { outcome: 'wicket', runs: 0, isWicket: true,  commentary: 'Bumrah to Kohli, OUT! Caught at mid-off. Big wicket!' },
  { outcome: 'wide',   runs: 1, isWicket: false, commentary: 'Wide outside off stump. Free hit next ball!' },
  { outcome: 'four',   runs: 4, isWicket: false, commentary: 'Pulled away through square leg, races to the boundary!' },
  { outcome: 'single', runs: 1, isWicket: false, commentary: 'Tucked off the pads, jogged through for one.' },
  { outcome: 'dot',    runs: 0, isWicket: false, commentary: 'Full length, driven straight to mid-off.' },
  { outcome: 'six',    runs: 6, isWicket: false, commentary: 'Swung over deep mid-wicket! Massive SIX!' },
];

export class CricbuzzScraper extends EventEmitter {
  private matchStates = new Map<string, MatchState>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private mockTimer: ReturnType<typeof setInterval> | null = null;
  private useMock = false;
  private mockBallIndex = 0;
  private mockOver = 14;
  private mockBall = 0;

  start() {
    console.log('[Cricbuzz] Starting scraper...');
    this.poll();
    this.pollTimer = setInterval(() => this.poll(), POLL_MS);
  }

  stop() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.mockTimer) clearInterval(this.mockTimer);
  }

  private async poll() {
    try {
      const matches = await this.fetchLiveIPLMatches();
      if (matches.length === 0) {
        if (!this.useMock) {
          console.log('[Cricbuzz] No live IPL matches found, running mock data');
          this.startMock();
        }
        return;
      }

      if (this.useMock) {
        this.stopMock();
      }

      await Promise.all(matches.map(m => this.pollMatch(m)));
    } catch (err: any) {
      if (!this.useMock) {
        console.log('[Cricbuzz] Scrape failed, switching to mock:', err.message);
        this.startMock();
      }
    }
  }

  private async fetchLiveIPLMatches(): Promise<LiveMatchInfo[]> {
    const res = await axios.get(`${CRICBUZZ_BASE}/cricket-match/live-matches`, {
      timeout: 8_000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
        'Accept': 'text/html,application/xhtml+xml',
      },
    });

    const $ = load(res.data);
    const matches: LiveMatchInfo[] = [];

    // Cricbuzz live match cards typically have class "cb-mtch-lst" or links like /live-cricket-scores/NNNNN/
    $('a[href*="/live-cricket-scores/"]').each((_i, el) => {
      const href = $(el).attr('href') ?? '';
      const text = $(el).text().toLowerCase();
      const isIPL = IPL_KEYWORDS.some(k => text.includes(k)) || href.toLowerCase().includes('ipl');

      if (!isIPL) return;

      const match = href.match(/\/live-cricket-scores\/(\d+)\//);
      if (!match) return;

      const cbId = match[1];
      const name = $(el).text().trim().replace(/\s+/g, ' ');
      const id = `cb_${cbId}`;

      if (!matches.find(m => m.cbId === cbId)) {
        matches.push({ id, name: name || `Match ${cbId}`, cbId });
      }
    });

    return matches;
  }

  private async pollMatch(match: LiveMatchInfo) {
    try {
      // Fetch the JSON commentary feed Cricbuzz serves
      const res = await axios.get(
        `${CRICBUZZ_BASE}/api/cricket-match/${match.cbId}/full-commentary/0`,
        {
          timeout: 6_000,
          headers: {
            'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
            'Accept': 'application/json',
            'Referer': `${CRICBUZZ_BASE}/`,
          },
        },
      );

      const data = res.data;
      const commentaryList: any[] = data?.commentaryList ?? [];
      if (commentaryList.length === 0) return;

      // Latest ball is first in list
      const latest = commentaryList[0];
      const overKey = latest?.overNumber;
      if (overKey === undefined) return;

      const overStr = String(overKey); // e.g. "14.3"
      const prev = this.matchStates.get(match.id);

      if (prev && prev.lastOver === overStr) return; // no new ball

      // Parse score from data
      const scorecard = data?.miniscore ?? {};
      const bat = scorecard?.batTeam ?? {};
      const bowl = scorecard?.bowlTeam ?? {};

      const team1: BallResult['team1'] = {
        name: bat?.teamName ?? match.name.split(' vs ')[0] ?? 'Team 1',
        shortName: bat?.teamSName ?? 'T1',
        score: bat?.score !== undefined ? `${bat.score}/${bat.wickets ?? 0}` : '−',
        overs: bat?.overs !== undefined ? String(bat.overs) : '0.0',
      };
      const team2: BallResult['team2'] = {
        name: bowl?.teamName ?? match.name.split(' vs ')[1] ?? 'Team 2',
        shortName: bowl?.teamSName ?? 'T2',
        score: '−',
        overs: '0.0',
      };

      const commentary: string = latest?.commText ?? '';
      const ball = this.parseBallResult(commentary, latest);

      const state: MatchState = { matchId: match.id, matchName: match.name, lastOver: overStr, team1, team2 };
      this.matchStates.set(match.id, state);

      const result: BallResult = {
        matchId: match.id,
        matchName: match.name,
        over: Math.floor(parseFloat(overStr)),
        ball: Math.round((parseFloat(overStr) % 1) * 10),
        totalOver: overStr,
        ...ball,
        commentary,
        team1,
        team2,
        striker: scorecard?.batsmanStriker?.batName ?? 'Batsman',
        bowler: scorecard?.bowlStriker?.bowlName ?? 'Bowler',
        requiredRR: scorecard?.reqRate,
        currentRR: scorecard?.currentRunRate,
      };

      console.log(`[Cricbuzz] New ball: ${match.name} ${overStr} → ${result.outcome} (${result.runs} runs)`);
      this.emit('newBall', result);
    } catch (err: any) {
      // Silently skip — will retry on next poll
    }
  }

  private parseBallResult(text: string, raw: any): Pick<BallResult, 'outcome' | 'runs' | 'isWicket' | 'isExtra' | 'extraType'> {
    const lower = text.toLowerCase();
    const runs: number = raw?.runs ?? 0;

    if (raw?.isWicket || lower.includes(' out') || lower.includes('wicket')) {
      return { outcome: 'wicket', runs: 0, isWicket: true, isExtra: false };
    }
    if (raw?.wideRuns || lower.includes('wide')) {
      return { outcome: 'wide', runs: raw?.wideRuns ?? 1, isWicket: false, isExtra: true, extraType: 'wide' };
    }
    if (raw?.noBallRuns || lower.includes('no ball') || lower.includes('no-ball')) {
      return { outcome: 'no_ball', runs: raw?.noBallRuns ?? 1, isWicket: false, isExtra: true, extraType: 'no_ball' };
    }
    if (runs === 6 || lower.includes(' six') || lower.includes('sixes')) {
      return { outcome: 'six', runs: 6, isWicket: false, isExtra: false };
    }
    if (runs === 4 || lower.includes(' four') || lower.includes('fours')) {
      return { outcome: 'four', runs: 4, isWicket: false, isExtra: false };
    }
    if (runs === 3) return { outcome: 'triple', runs: 3, isWicket: false, isExtra: false };
    if (runs === 2) return { outcome: 'double', runs: 2, isWicket: false, isExtra: false };
    if (runs === 1) return { outcome: 'single', runs: 1, isWicket: false, isExtra: false };
    return { outcome: 'dot', runs: 0, isWicket: false, isExtra: false };
  }

  // ── Mock mode: simulates live balls every 20 seconds ──────────────────────
  private startMock() {
    if (this.useMock) return;
    this.useMock = true;

    const mockMatchId = 'mock_ipl_001';
    const mockMatchName = 'CSK vs MI · IPL 2026';

    // Seed initial state
    this.matchStates.set(mockMatchId, {
      matchId: mockMatchId, matchName: mockMatchName,
      lastOver: '14.0',
      team1: { name: 'Chennai Super Kings', shortName: 'CSK', score: '142/3', overs: '14.0' },
      team2: { name: 'Mumbai Indians',      shortName: 'MI',  score: '−',     overs: '0.0'  },
    });

    this.mockTimer = setInterval(() => {
      this.mockBall++;
      if (this.mockBall > 6) { this.mockBall = 1; this.mockOver++; }

      const m = MOCK_OUTCOMES[this.mockBallIndex % MOCK_OUTCOMES.length];
      this.mockBallIndex++;

      const state = this.matchStates.get(mockMatchId)!;
      const overStr = `${this.mockOver}.${this.mockBall}`;

      // Simulate score advance
      const [runs, wkts] = state.team1.score.split('/').map(Number);
      const newWkts = m.isWicket ? wkts + 1 : wkts;
      const newScore = `${runs + m.runs}/${newWkts}`;

      state.lastOver = overStr;
      state.team1.score = newScore;
      state.team1.overs = overStr;

      const result: BallResult = {
        matchId: mockMatchId,
        matchName: mockMatchName,
        over: this.mockOver,
        ball: this.mockBall,
        totalOver: overStr,
        outcome: m.outcome,
        runs: m.runs,
        isWicket: m.outcome === 'wicket',
        isExtra: m.outcome === 'wide' || m.outcome === 'no_ball',
        extraType: m.outcome === 'wide' ? 'wide' : m.outcome === 'no_ball' ? 'no_ball' : undefined,
        commentary: m.commentary,
        team1: { ...state.team1 },
        team2: { ...state.team2 },
        striker: 'V. Kohli',
        bowler: 'J. Bumrah',
        requiredRR: 9.4,
        currentRR: 10.14,
      };

      console.log(`[Cricbuzz Mock] Ball: ${overStr} → ${result.outcome}`);
      this.emit('newBall', result);
    }, 20_000);
  }

  private stopMock() {
    if (!this.useMock) return;
    this.useMock = false;
    if (this.mockTimer) { clearInterval(this.mockTimer); this.mockTimer = null; }
  }
}

export const cricbuzzScraper = new CricbuzzScraper();
