/**
 * Cricket API service
 * Uses CricAPI (cricapi.com) when CRICKET_API_KEY is set.
 * Falls back to realistic mock data when key is absent.
 */
import axios from 'axios';

const BASE = 'https://api.cricapi.com/v1';
const KEY  = process.env.CRICKET_API_KEY;

// ─── Types ─────────────────────────────────────────────────────────────────────
export interface LiveTeam {
  name: string;
  shortName: string;
  score: string;   // e.g. "184/3"
  overs: string;   // e.g. "18.4"
}

export interface LiveMatch {
  id: string;
  name: string;
  matchType: string;   // 'T20' | 'ODI' | 'Test'
  status: string;      // 'live' | 'upcoming' | 'completed'
  venue: string;
  series: string;
  team1: LiveTeam;
  team2: LiveTeam;
  currentBatsmen: string[];
  currentBowler: string;
  lastBall: string;
  requiredRR?: number;
  currentRR?: number;
  fetchedAt: number;
}

export interface MatchEvent {
  matchId: string;
  type: 'ball' | 'wicket' | 'over_end' | 'innings_break';
  ball?: string;
  runs?: number;
  isWicket?: boolean;
  commentary: string;
  score: string;
  timestamp: number;
}

// ─── CricAPI fetch ─────────────────────────────────────────────────────────────
async function fetchFromCricAPI(): Promise<LiveMatch[]> {
  const { data } = await axios.get(`${BASE}/currentMatches`, {
    params: { apikey: KEY, offset: 0 },
    timeout: 8000,
  });

  if (!data.data) return [];

  return data.data
    .filter((m: any) => m.matchStarted && !m.matchEnded)
    .map((m: any): LiveMatch => {
      const t1 = m.teamInfo?.[0] ?? {};
      const t2 = m.teamInfo?.[1] ?? {};
      const s1 = m.score?.[0] ?? {};
      const s2 = m.score?.[1] ?? {};

      return {
        id: m.id,
        name: m.name,
        matchType: m.matchType?.toUpperCase() ?? 'T20',
        status: 'live',
        venue: m.venue ?? 'Unknown',
        series: m.series_id ?? 'IPL 2025',
        team1: {
          name: t1.name ?? m.teams?.[0] ?? 'Team A',
          shortName: t1.shortname ?? (m.teams?.[0] ?? 'A').slice(0, 3).toUpperCase(),
          score: s1.r != null ? `${s1.r}/${s1.w ?? 0}` : '--',
          overs: s1.o != null ? String(s1.o) : '0.0',
        },
        team2: {
          name: t2.name ?? m.teams?.[1] ?? 'Team B',
          shortName: t2.shortname ?? (m.teams?.[1] ?? 'B').slice(0, 3).toUpperCase(),
          score: s2.r != null ? `${s2.r}/${s2.w ?? 0}` : '--',
          overs: s2.o != null ? String(s2.o) : '0.0',
        },
        currentBatsmen: [],
        currentBowler: '',
        lastBall: '',
        fetchedAt: Date.now(),
      };
    });
}

// ─── Mock data (realistic IPL scenarios) ───────────────────────────────────────
let mockTick = 0;
function advanceMock() {
  mockTick++;
  const ball = mockTick % 6;
  const over = Math.floor((mockTick % 120) / 6) + 15;
  const runs = [0, 1, 1, 4, 6, 0, 2, 1, 'W', 1, 4, 6][mockTick % 12];
  const isW  = runs === 'W';
  const r    = isW ? 0 : Number(runs);

  // Advance CSK score
  MOCK[0].team2.score = (() => {
    const [rs, ws] = MOCK[0].team2.score.split('/').map(Number);
    return `${rs + r}/${ws + (isW ? 1 : 0)}`;
  })();
  MOCK[0].team2.overs = `${over}.${ball}`;
  MOCK[0].lastBall    = isW ? 'W' : String(r);

  return { ball: `${over}.${ball + 1}`, runs: r, isWicket: isW };
}

const MOCK: LiveMatch[] = [
  {
    id: 'mock_csk_mi',
    name: 'CSK vs MI, Match 32',
    matchType: 'T20',
    status: 'live',
    venue: 'Chepauk, Chennai',
    series: 'IPL 2025',
    team1: { name: 'Mumbai Indians', shortName: 'MI',  score: '189/4', overs: '20.0' },
    team2: { name: 'Chennai Super Kings', shortName: 'CSK', score: '142/3', overs: '15.2' },
    currentBatsmen: ['MS Dhoni', 'R Jadeja'],
    currentBowler: 'J Bumrah',
    lastBall: '4',
    requiredRR: 12.4,
    currentRR: 9.3,
    fetchedAt: Date.now(),
  },
  {
    id: 'mock_rcb_kkr',
    name: 'RCB vs KKR, Match 33',
    matchType: 'T20',
    status: 'live',
    venue: 'Chinnaswamy, Bengaluru',
    series: 'IPL 2025',
    team1: { name: 'Kolkata Knight Riders', shortName: 'KKR', score: '176/6', overs: '20.0' },
    team2: { name: 'Royal Challengers Bengaluru', shortName: 'RCB', score: '98/2', overs: '12.0' },
    currentBatsmen: ['V Kohli', 'G Maxwell'],
    currentBowler: 'S Narine',
    lastBall: '6',
    requiredRR: 9.8,
    currentRR: 8.2,
    fetchedAt: Date.now(),
  },
  {
    id: 'mock_srh_dc',
    name: 'SRH vs DC, Match 34',
    matchType: 'T20',
    status: 'upcoming',
    venue: 'Rajiv Gandhi Stadium, Hyderabad',
    series: 'IPL 2025',
    team1: { name: 'Sunrisers Hyderabad', shortName: 'SRH', score: '--', overs: '0.0' },
    team2: { name: 'Delhi Capitals',      shortName: 'DC',  score: '--', overs: '0.0' },
    currentBatsmen: [],
    currentBowler: '',
    lastBall: '',
    fetchedAt: Date.now(),
  },
];

// ─── Public API ────────────────────────────────────────────────────────────────
let cachedMatches: LiveMatch[] = [...MOCK];
let lastFetch = 0;

export async function getLiveMatches(): Promise<LiveMatch[]> {
  if (KEY) {
    const now = Date.now();
    if (now - lastFetch > 30_000) {
      try {
        cachedMatches = await fetchFromCricAPI();
        lastFetch = now;
        console.log(`[Cricket] Fetched ${cachedMatches.length} live matches from CricAPI`);
      } catch (err: any) {
        console.warn('[Cricket] CricAPI error, using cache:', err.message);
      }
    }
    return cachedMatches;
  }

  // Mock mode: tick scores forward every poll
  if (Date.now() - lastFetch > 30_000) {
    advanceMock();
    MOCK.forEach(m => { m.fetchedAt = Date.now(); });
    lastFetch = Date.now();
  }
  return MOCK;
}

export function getMatchById(id: string): LiveMatch | undefined {
  return cachedMatches.find(m => m.id === id) ?? MOCK.find(m => m.id === id);
}

export function generateMatchEvent(match: LiveMatch): MatchEvent {
  const { ball, runs, isWicket } = advanceMock();
  const comments = isWicket
    ? ['WICKET! Big breakthrough!', 'OUT! The crowd erupts!']
    : runs === 6 ? ['SIX!! Into the stands!', 'MAXIMUM! Huge hit!']
    : runs === 4 ? ['FOUR! Racing to the boundary!', 'Beautiful shot for FOUR!']
    : runs === 0 ? ['Dot ball! Good delivery.', 'Beaten! Dot ball.']
    : [`${runs} run${runs > 1 ? 's' : ''} taken.`];

  return {
    matchId: match.id,
    type: isWicket ? 'wicket' : 'ball',
    ball,
    runs,
    isWicket,
    commentary: comments[Math.floor(Math.random() * comments.length)],
    score: match.team2.score,
    timestamp: Date.now(),
  };
}
