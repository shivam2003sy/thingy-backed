import { Server, Socket } from 'socket.io';
import { GameManager } from '../game/GameManager';
import { MatchmakingQueue } from '../matchmaking/MatchmakingQueue';
import { upsertProfile, getLeaderboard, spendTokens, awardTokens } from '../db/supabase';
import { getAllContests, getContestById, joinContest } from '../events/EventManager';
import { getLiveMatches } from '../cricket/cricketApi';
import { BallStormManager } from '../ballstorm/BallStormManager';
import { BallOutcome } from '../cricket/cricbuzzScraper';

export function registerHandlers(io: Server, ballStorm: BallStormManager) {
  const gameManager = new GameManager(io);
  const queue = new MatchmakingQueue((p1, p2) => gameManager.createMatch(p1, p2));

  io.on('connection', (socket: Socket) => {
    console.log(`[Socket] Connected: ${socket.id}`);

    // ── 1v1 MATCHMAKING ──────────────────────────────────────────────────────
    socket.on('findMatch', async (data: { userId: string; username: string; fcmToken?: string }) => {
      if (!data?.userId || !data?.username) {
        socket.emit('error', { message: 'userId and username required' });
        return;
      }
      await upsertProfile({ id: data.userId, username: data.username, fcm_token: data.fcmToken }).catch(() => {});
      queue.join({ socketId: socket.id, userId: data.userId, username: data.username });
      socket.emit('searching', { queueSize: queue.size() });
    });

    socket.on('submitPrediction', (data: { optionId: string }) => {
      if (!data?.optionId) { socket.emit('error', { message: 'optionId required' }); return; }
      gameManager.submitPrediction(socket.id, data.optionId);
    });

    socket.on('cancelMatchmaking', () => {
      queue.leave(socket.id);
      socket.emit('matchmakingCancelled');
    });

    // ── COMMUNITY EVENTS ─────────────────────────────────────────────────────
    socket.on('getContests', () => {
      socket.emit('contests', getAllContests());
    });

    socket.on('joinContest', async (data: { contestId: string; userId: string; optionId: string }) => {
      const { contestId, userId, optionId } = data ?? {};
      if (!contestId || !userId || !optionId) {
        socket.emit('error', { message: 'contestId, userId, optionId required' });
        return;
      }

      const contest = getContestById(contestId);
      if (!contest) { socket.emit('error', { message: 'Contest not found' }); return; }

      // Deduct tokens
      const spent = await spendTokens(userId, contest.entryFee);
      if (!spent) { socket.emit('error', { message: 'Insufficient tokens' }); return; }

      const result = joinContest(contestId, userId, optionId);
      if (!result.ok) {
        await awardTokens(userId, contest.entryFee); // refund
        socket.emit('error', { message: result.error });
        return;
      }

      socket.emit('contestJoined', { contestId, entryFee: contest.entryFee, contest: result.contest });
      io.emit('contestUpdated', result.contest); // broadcast updated participant count
    });

    // ── LIVE DATA ─────────────────────────────────────────────────────────────
    socket.on('getLiveMatches', async () => {
      const matches = await getLiveMatches();
      socket.emit('liveMatches', matches);
    });

    // ── LEADERBOARD ──────────────────────────────────────────────────────────
    socket.on('getLeaderboard', async () => {
      socket.emit('leaderboard', await getLeaderboard());
    });

    // ── BALL RUSH ─────────────────────────────────────────────────────────────
    socket.on('getBallRushMatches', () => {
      socket.emit('ballRushMatchList', ballStorm.getLiveMatches());
    });

    socket.on('subscribeBallRush', ({ matchId }: { matchId: string }) => {
      if (!matchId) return;
      const ok = ballStorm.subscribe(matchId, socket.id);
      if (!ok) socket.emit('error', { message: 'Match not found or not active' });
    });

    socket.on('unsubscribeBallRush', ({ matchId }: { matchId: string }) => {
      if (matchId) ballStorm.unsubscribe(matchId, socket.id);
    });

    socket.on('submitBallRushPrediction', async (data: {
      matchId: string; userId: string; username: string;
      optionId: BallOutcome; tokensBet: number;
    }) => {
      const { matchId, userId, username, optionId, tokensBet } = data ?? {};
      if (!matchId || !userId || !optionId) {
        socket.emit('error', { message: 'matchId, userId, optionId required' });
        return;
      }
      const result = await ballStorm.submitPrediction(matchId, userId, username, optionId, tokensBet ?? 20, socket.id);
      if (!result.ok) socket.emit('error', { message: result.error });
      else socket.emit('ballRushPredictionAccepted', { matchId, optionId });
    });

    // ── DISCONNECT ───────────────────────────────────────────────────────────
    socket.on('disconnect', (reason) => {
      console.log(`[Socket] Disconnected: ${socket.id} — ${reason}`);
      queue.leave(socket.id);
      gameManager.handleDisconnect(socket.id);
      ballStorm.unsubscribeAll(socket.id);
    });
  });
}
