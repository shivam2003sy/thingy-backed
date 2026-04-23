/**
 * Community Events — prediction contests open to all users (not just 1v1).
 * Server generates events from live match state, users join by spending tokens,
 * winners share the prize pool.
 */
import { Server } from 'socket.io';
import { getLiveMatches, LiveMatch, getMatchById } from '../cricket/cricketApi';
import { supabase } from '../db/supabase';

// ─── Types ─────────────────────────────────────────────────────────────────────
export type ContestType =
  | 'match_winner'      // Who wins the match?
  | 'over_runs'         // Total runs in next over (range)
  | 'next_wicket_over'  // Which over will the next wicket fall?
  | 'player_milestone'  // Will X score 50+?
  | 'last_over_total';  // Total runs in last over

export interface ContestOption {
  id: string;
  label: string;
  icon: string;
}

export interface Contest {
  id: string;
  matchId: string;
  matchName: string;
  type: ContestType;
  title: string;
  description: string;
  options: ContestOption[];
  entryFee: number;        // tokens
  prizePool: number;       // tokens (grows as users join)
  maxParticipants: number;
  participants: number;
  endsAt: number;          // epoch ms
  status: 'open' | 'locked' | 'resolved';
  winnerOptionId?: string;
  createdAt: number;
}

interface ContestEntry {
  contestId: string;
  userId: string;
  optionId: string;
  tokens: number;
  timestamp: number;
}

// ─── In-memory state ───────────────────────────────────────────────────────────
const contests = new Map<string, Contest>();
const entries  = new Map<string, ContestEntry[]>(); // contestId → entries

// ─── Helpers ──────────────────────────────────────────────────────────────────
function uid() { return `ev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`; }

function makeContests(match: LiveMatch): Contest[] {
  const base = { matchId: match.id, matchName: match.name, participants: 0, createdAt: Date.now() };
  const shortName = match.name.split(',')[0];
  const t1 = match.team1.shortName;
  const t2 = match.team2.shortName;

  const list: Contest[] = [];

  // 1. Match Winner
  if (match.status === 'live' || match.status === 'upcoming') {
    list.push({
      ...base,
      id: uid(),
      type: 'match_winner',
      title: `🏆 Who wins ${shortName}?`,
      description: `Predict the match winner. Pays out at end of match.`,
      options: [
        { id: t1.toLowerCase(), label: t1, icon: '🏏' },
        { id: t2.toLowerCase(), label: t2, icon: '🎯' },
      ],
      entryFee: 50,
      prizePool: 1000,
      maxParticipants: 10000,
      endsAt: Date.now() + 3 * 60 * 60 * 1000,
      status: 'open',
    });
  }

  if (match.status === 'live') {
    // 2. Over runs range
    const currentOver = parseFloat(match.team2.overs || '0');
    if (currentOver < 19) {
      list.push({
        ...base,
        id: uid(),
        type: 'over_runs',
        title: `💨 Over ${Math.floor(currentOver) + 1} Runs?`,
        description: `How many runs will ${t2} score in this over?`,
        options: [
          { id: '0_5',  label: '0 – 5',   icon: '⚫' },
          { id: '6_9',  label: '6 – 9',   icon: '🏃' },
          { id: '10_14',label: '10 – 14', icon: '🏏' },
          { id: '15p',  label: '15+',     icon: '🔥' },
        ],
        entryFee: 30,
        prizePool: 500,
        maxParticipants: 5000,
        endsAt: Date.now() + 8 * 60 * 1000,
        status: 'open',
      });
    }

    // 3. Last over total (if in last 3 overs)
    if (currentOver >= 17) {
      const required = match.requiredRR;
      list.push({
        ...base,
        id: uid(),
        type: 'last_over_total',
        title: `🔥 Last Over — ${t2} Chase?`,
        description: `Will ${t2} win from here?${required ? ` Needs ${(required * 1).toFixed(1)} RPO.` : ''}`,
        options: [
          { id: 'yes', label: `${t2} Wins`,  icon: '🏆' },
          { id: 'no',  label: `${t1} Wins`,  icon: '🛡️' },
          { id: 'tie', label: 'Super Over',  icon: '⚡' },
        ],
        entryFee: 100,
        prizePool: 3000,
        maxParticipants: 20000,
        endsAt: Date.now() + 12 * 60 * 1000,
        status: 'open',
      });
    }

    // 4. Player milestone
    const batsmen = match.currentBatsmen;
    if (batsmen.length > 0) {
      list.push({
        ...base,
        id: uid(),
        type: 'player_milestone',
        title: `🎯 Will ${batsmen[0]} hit 50?`,
        description: `Predict if ${batsmen[0]} reaches a half-century in this innings.`,
        options: [
          { id: 'yes', label: 'Yes, 50+', icon: '✅' },
          { id: 'no',  label: 'No',       icon: '❌' },
        ],
        entryFee: 40,
        prizePool: 800,
        maxParticipants: 8000,
        endsAt: Date.now() + 2 * 60 * 60 * 1000,
        status: 'open',
      });
    }
  }

  return list;
}

// ─── Public methods ────────────────────────────────────────────────────────────
export async function refreshContests() {
  const matches = await getLiveMatches();
  const existingMatchIds = new Set([...contests.values()].map(c => c.matchId));

  for (const match of matches) {
    if (!existingMatchIds.has(match.id)) {
      const newContests = makeContests(match);
      newContests.forEach(c => {
        contests.set(c.id, c);
        entries.set(c.id, []);
      });
      console.log(`[Events] Generated ${newContests.length} contests for ${match.name}`);
    }
  }
}

export function getAllContests(): Contest[] {
  return [...contests.values()]
    .filter(c => c.status === 'open')
    .sort((a, b) => b.prizePool - a.prizePool);
}

export function getContestById(id: string): Contest | undefined {
  return contests.get(id);
}

export function joinContest(
  contestId: string,
  userId: string,
  optionId: string,
): { ok: boolean; error?: string; contest?: Contest } {
  const contest = contests.get(contestId);
  if (!contest) return { ok: false, error: 'Contest not found' };
  if (contest.status !== 'open') return { ok: false, error: 'Contest is closed' };
  if (Date.now() > contest.endsAt) {
    contest.status = 'locked';
    return { ok: false, error: 'Contest has ended' };
  }

  const existing = entries.get(contestId) ?? [];
  if (existing.some(e => e.userId === userId)) return { ok: false, error: 'Already joined' };

  existing.push({ contestId, userId, optionId, tokens: contest.entryFee, timestamp: Date.now() });
  entries.set(contestId, existing);

  contest.participants += 1;
  contest.prizePool += Math.floor(contest.entryFee * 0.85); // 15% rake

  return { ok: true, contest };
}

export function resolveContest(contestId: string, winnerOptionId: string): ContestEntry[] {
  const contest = contests.get(contestId);
  if (!contest) return [];

  contest.status = 'resolved';
  contest.winnerOptionId = winnerOptionId;

  const contestEntries = entries.get(contestId) ?? [];
  const winners = contestEntries.filter(e => e.optionId === winnerOptionId);
  if (winners.length === 0) return [];

  const share = Math.floor(contest.prizePool / winners.length);
  console.log(`[Events] Contest ${contestId} resolved. ${winners.length} winners, ${share} tokens each`);

  return winners.map(w => ({ ...w, tokens: share }));
}

export function startEventRefreshLoop(io: Server, intervalMs = 60_000) {
  refreshContests();

  setInterval(async () => {
    await refreshContests();
    const open = getAllContests();
    io.emit('contestsUpdated', open);
  }, intervalMs);

  // Auto-lock contests past their end time
  setInterval(() => {
    const now = Date.now();
    contests.forEach(c => {
      if (c.status === 'open' && now > c.endsAt) {
        c.status = 'locked';
        io.emit('contestLocked', { contestId: c.id });
      }
    });
  }, 10_000);
}
