/**
 * Cricket API service
 * Uses CricAPI (cricapi.com) when CRICKET_API_KEY is set.
 * Falls back to realistic mock data when key is absent.
 */
import axios from 'axios';

const BASE = 'https://api.cricapi.com/v1';
const KEY  = process.env.CRICKET_API_KEY;

// ─── Core match types (used by BallStorm / 1v1) ────────────────────────────────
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

// ─── Extended CricAPI types ────────────────────────────────────────────────────

export interface CricMatch {
  id: string;
  name: string;
  matchType: string;
  status: string;
  ms: 'live' | 'fixture' | 'result';
  venue?: string;
  date?: string;
  dateTimeGMT?: string;
  series?: string;
  series_id?: string;
  teams?: string[];
  teamInfo?: { name: string; shortname: string; img: string }[];
  score?: { r: number; w: number; o: number; inning: string }[];
  t1?: string;
  t2?: string;
  t1s?: string;
  t2s?: string;
  t1img?: string;
  t2img?: string;
  matchStarted?: boolean;
  matchEnded?: boolean;
  fantasyEnabled?: boolean;
}

export interface CricSeries {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  odi: number;
  t20: number;
  test: number;
  squads: number;
  matches: number;
}

export interface CricSeriesInfo {
  info: CricSeries;
  matchList: {
    id: string;
    name: string;
    matchType: string;
    status: string;
    venue: string;
    date: string;
    dateTimeGMT: string;
    teams: string[];
    matchStarted: boolean;
    matchEnded: boolean;
  }[];
}

export interface CricPlayer {
  id: string;
  name: string;
  country: string;
}

export interface CricPlayerStat {
  fn: string;       // 'batting' | 'bowling'
  matchtype: string; // 'odi' | 't20' | 'test'
  stat: string;
  value: string;
}

export interface CricPlayerDetail {
  id: string;
  name: string;
  role?: string;
  battingStyle?: string;
  bowlingStyle?: string;
  placeOfBirth?: string;
  country: string;
  playerImg?: string;
  stats: CricPlayerStat[];
}

// ─── IPL / India filter ────────────────────────────────────────────────────────
const IPL_TEAMS = new Set([
  'Chennai Super Kings', 'Mumbai Indians', 'Royal Challengers Bengaluru',
  'Kolkata Knight Riders', 'Sunrisers Hyderabad', 'Delhi Capitals',
  'Rajasthan Royals', 'Punjab Kings', 'Lucknow Super Giants', 'Gujarat Titans',
]);

function isIplOrIndia(m: { name?: string; series?: string; teams?: string[]; t1?: string; t2?: string }): boolean {
  const haystack = [
    m.name ?? '', m.series ?? '',
    ...(m.teams ?? []),
    m.t1 ?? '', m.t2 ?? '',
  ].join(' ').toLowerCase();

  if (haystack.includes('indian premier league') || haystack.includes('ipl')) return true;
  if (haystack.includes(' india ') || haystack.includes('india women') ||
      haystack.startsWith('india') || haystack.includes(',india') ||
      haystack.includes('india,')) return true;

  // Check IPL franchise teams
  const allTeams = [...(m.teams ?? []), m.t1 ?? '', m.t2 ?? ''];
  return allTeams.some(t => IPL_TEAMS.has(t.replace(/\s*\[.*?\]/, '').trim()));
}

// ─── Internal caches ───────────────────────────────────────────────────────────
const cache = {
  matches:     { data: null as CricMatch[] | null,     at: 0, ttl: 30_000 },
  series:      { data: null as CricSeries[] | null,    at: 0, ttl: 300_000 },
  seriesInfo:  new Map<string, { data: CricSeriesInfo; at: number }>(),
  playerInfo:  new Map<string, { data: CricPlayerDetail; at: number }>(),
};
const SERIES_INFO_TTL  = 300_000;
const PLAYER_INFO_TTL  = 600_000;

function apiParams(extra: Record<string, any> = {}) {
  return { apikey: KEY, offset: 0, ...extra };
}

// ─── CricAPI fetch helpers ─────────────────────────────────────────────────────

export async function getMatches(offset = 0): Promise<CricMatch[]> {
  const now = Date.now();
  if (cache.matches.data && now - cache.matches.at < cache.matches.ttl) {
    return cache.matches.data;
  }
  const { data } = await axios.get(`${BASE}/currentMatches`, {
    params: apiParams({ offset }),
    timeout: 8000,
  });
  const matches: CricMatch[] = (data.data ?? []).map((m: any): CricMatch => ({
    id:           m.id,
    name:         m.name ?? '',
    matchType:    m.matchType ?? '',
    status:       m.status ?? '',
    ms:           m.ms ?? (m.matchStarted && !m.matchEnded ? 'live' : m.matchEnded ? 'result' : 'fixture'),
    venue:        m.venue,
    date:         m.date,
    dateTimeGMT:  m.dateTimeGMT,
    series:       m.series,
    series_id:    m.series_id,
    teams:        m.teams,
    teamInfo:     m.teamInfo,
    score:        m.score,
    t1:           m.t1,
    t2:           m.t2,
    t1s:          m.t1s,
    t2s:          m.t2s,
    t1img:        m.t1img,
    t2img:        m.t2img,
    matchStarted: m.matchStarted,
    matchEnded:   m.matchEnded,
    fantasyEnabled: m.fantasyEnabled,
  }));
  const filtered = matches.filter(isIplOrIndia);
  cache.matches.data = filtered;
  cache.matches.at   = now;
  return filtered;
}

export async function getSeriesList(): Promise<CricSeries[]> {
  const now = Date.now();
  if (cache.series.data && now - cache.series.at < cache.series.ttl) {
    return cache.series.data;
  }
  // Derive series list from match data — avoids the /series endpoint which only
  // shows far-future international tours, not the current IPL season.
  const matches = await getMatches();
  const seen = new Map<string, CricSeries>();
  for (const m of matches) {
    const key = m.series ?? m.name.split(',')[0];
    if (!key || seen.has(key)) continue;
    const sameSeriesCount = matches.filter(x => (x.series ?? '') === key).length;
    seen.set(key, {
      id:        m.series_id ?? key,
      name:      key,
      startDate: m.date ?? '',
      endDate:   '',
      odi:       0,
      t20:       0,
      test:      0,
      squads:    0,
      matches:   sameSeriesCount,
    });
  }
  const result = [...seen.values()];
  cache.series.data = result;
  cache.series.at   = now;
  return result;
}

export async function getSeriesInfo(id: string): Promise<CricSeriesInfo> {
  const cached = cache.seriesInfo.get(id);
  if (cached && Date.now() - cached.at < SERIES_INFO_TTL) return cached.data;

  const { data } = await axios.get(`${BASE}/series_info`, {
    params: { apikey: KEY, id },
    timeout: 8000,
  });
  const raw = data.data;
  const result: CricSeriesInfo = {
    info: {
      id:        raw.info.id,
      name:      raw.info.name,
      startDate: raw.info.startDate ?? '',
      endDate:   raw.info.enddate ?? '',
      odi:       raw.info.odi ?? 0,
      t20:       raw.info.t20 ?? 0,
      test:      raw.info.test ?? 0,
      squads:    raw.info.squads ?? 0,
      matches:   raw.info.matches ?? 0,
    },
    matchList: (raw.matchList ?? []).map((m: any) => ({
      id:           m.id,
      name:         m.name,
      matchType:    m.matchType ?? '',
      status:       m.status ?? '',
      venue:        m.venue ?? '',
      date:         m.date ?? '',
      dateTimeGMT:  m.dateTimeGMT ?? '',
      teams:        m.teams ?? [],
      matchStarted: m.matchStarted ?? false,
      matchEnded:   m.matchEnded ?? false,
    })),
  };
  cache.seriesInfo.set(id, { data: result, at: Date.now() });
  return result;
}

export async function searchPlayers(query: string, offset = 0): Promise<CricPlayer[]> {
  const { data } = await axios.get(`${BASE}/players`, {
    params: { apikey: KEY, offset, search: query },
    timeout: 8000,
  });
  return (data.data ?? []).map((p: any): CricPlayer => ({
    id:      p.id,
    name:    p.name,
    country: p.country ?? '',
  }));
}

export async function getPlayerInfo(id: string): Promise<CricPlayerDetail> {
  const cached = cache.playerInfo.get(id);
  if (cached && Date.now() - cached.at < PLAYER_INFO_TTL) return cached.data;

  const { data } = await axios.get(`${BASE}/players_info`, {
    params: { apikey: KEY, id },
    timeout: 8000,
  });
  const p = data.data;
  const result: CricPlayerDetail = {
    id:           p.id,
    name:         p.name,
    role:         p.role,
    battingStyle: p.battingStyle,
    bowlingStyle: p.bowlingStyle,
    placeOfBirth: p.placeOfBirth,
    country:      p.country ?? '',
    playerImg:    p.playerImg,
    stats:        (p.stats ?? []).map((s: any): CricPlayerStat => ({
      fn:        s.fn,
      matchtype: s.matchtype,
      stat:      (s.stat ?? '').trim(),
      value:     (s.value ?? '').trim(),
    })),
  };
  cache.playerInfo.set(id, { data: result, at: Date.now() });
  return result;
}

// ─── Legacy live-match fetch (used by BallStorm + 1v1) ────────────────────────
async function fetchFromCricAPI(): Promise<LiveMatch[]> {
  const { data } = await axios.get(`${BASE}/currentMatches`, {
    params: { apikey: KEY, offset: 0 },
    timeout: 8000,
  });

  if (!data.data) return [];

  return data.data
    .filter((m: any) => m.matchStarted && !m.matchEnded && isIplOrIndia({ name: m.name, series: m.series_id, teams: m.teams }))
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
        series: m.series_id ?? '',
        team1: {
          name:      t1.name ?? m.teams?.[0] ?? 'Team A',
          shortName: t1.shortname ?? (m.teams?.[0] ?? 'A').slice(0, 3).toUpperCase(),
          score:     s1.r != null ? `${s1.r}/${s1.w ?? 0}` : '--',
          overs:     s1.o != null ? String(s1.o) : '0.0',
        },
        team2: {
          name:      t2.name ?? m.teams?.[1] ?? 'Team B',
          shortName: t2.shortname ?? (m.teams?.[1] ?? 'B').slice(0, 3).toUpperCase(),
          score:     s2.r != null ? `${s2.r}/${s2.w ?? 0}` : '--',
          overs:     s2.o != null ? String(s2.o) : '0.0',
        },
        currentBatsmen: [],
        currentBowler:  '',
        lastBall:       '',
        fetchedAt:      Date.now(),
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
    team1: { name: 'Mumbai Indians',      shortName: 'MI',  score: '189/4', overs: '20.0' },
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
    team1: { name: 'Kolkata Knight Riders',    shortName: 'KKR', score: '176/6', overs: '20.0' },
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
    matchId:   match.id,
    type:      isWicket ? 'wicket' : 'ball',
    ball,
    runs,
    isWicket,
    commentary: comments[Math.floor(Math.random() * comments.length)],
    score:     match.team2.score,
    timestamp: Date.now(),
  };
}
