import { Server, Socket } from 'socket.io';
import { MatchScenario, BallResult, simulateBall, getRandomScenario } from './scenarios';
import { calculatePoints, determineWinner } from './scoring';
import { saveMatchResult } from '../db/supabase';

const TOTAL_BALLS = 6;
const PREDICTION_TIMEOUT_MS = 12_000;
const RANDOM_OPTIONS = ['dot', 'single', 'boundary', 'six', 'wicket', 'extra'];

interface Player {
  socketId: string;
  userId: string;
  username: string;
  score: number;
  prediction: string | null;
}

interface RoundRecord {
  ball: number;
  result: BallResult;
  p1PredictionId: string;
  p2PredictionId: string;
  p1Points: number;
  p2Points: number;
}

interface ActiveMatch {
  matchId: string;
  scenario: MatchScenario;
  player1: Player;
  player2: Player;
  currentBall: number;
  runsScored: number;
  rounds: RoundRecord[];
  predictionTimer: ReturnType<typeof setTimeout> | null;
}

export class GameManager {
  private matches = new Map<string, ActiveMatch>();
  private socketToMatch = new Map<string, string>(); // socketId → matchId

  constructor(private io: Server) {}

  createMatch(
    p1: { socketId: string; userId: string; username: string },
    p2: { socketId: string; userId: string; username: string },
  ) {
    const matchId = `match_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const scenario = getRandomScenario();

    const match: ActiveMatch = {
      matchId,
      scenario,
      player1: { ...p1, score: 0, prediction: null },
      player2: { ...p2, score: 0, prediction: null },
      currentBall: 1,
      runsScored: 0,
      rounds: [],
      predictionTimer: null,
    };

    this.matches.set(matchId, match);
    this.socketToMatch.set(p1.socketId, matchId);
    this.socketToMatch.set(p2.socketId, matchId);

    // Notify both players
    this.io.to(p1.socketId).emit('matchFound', {
      matchId,
      scenario,
      opponentName: p2.username,
    });
    this.io.to(p2.socketId).emit('matchFound', {
      matchId,
      scenario,
      opponentName: p1.username,
    });

    this.startPredictionPhase(match);
  }

  submitPrediction(socketId: string, optionId: string) {
    const matchId = this.socketToMatch.get(socketId);
    if (!matchId) return;

    const match = this.matches.get(matchId);
    if (!match) return;
    if (match.currentBall > TOTAL_BALLS) return;

    const isP1 = match.player1.socketId === socketId;
    const player = isP1 ? match.player1 : match.player2;

    if (player.prediction !== null) return; // already submitted
    player.prediction = optionId;

    // Both submitted → reveal now
    if (match.player1.prediction !== null && match.player2.prediction !== null) {
      this.revealBall(match);
    }
  }

  handleDisconnect(socketId: string) {
    const matchId = this.socketToMatch.get(socketId);
    if (!matchId) return;

    const match = this.matches.get(matchId);
    if (!match) return;

    // Forfeit: disconnected player loses
    const isP1 = match.player1.socketId === socketId;
    const opponent = isP1 ? match.player2 : match.player1;

    if (match.predictionTimer) clearTimeout(match.predictionTimer);

    this.io.to(opponent.socketId).emit('opponentDisconnected');
    this.cleanup(match);
  }

  private startPredictionPhase(match: ActiveMatch) {
    match.player1.prediction = null;
    match.player2.prediction = null;

    if (match.predictionTimer) clearTimeout(match.predictionTimer);

    match.predictionTimer = setTimeout(() => {
      // Auto-pick for anyone who didn't submit
      if (match.player1.prediction === null) {
        match.player1.prediction = RANDOM_OPTIONS[Math.floor(Math.random() * RANDOM_OPTIONS.length)];
      }
      if (match.player2.prediction === null) {
        match.player2.prediction = RANDOM_OPTIONS[Math.floor(Math.random() * RANDOM_OPTIONS.length)];
      }
      this.revealBall(match);
    }, PREDICTION_TIMEOUT_MS);
  }

  private revealBall(match: ActiveMatch) {
    if (match.predictionTimer) clearTimeout(match.predictionTimer);

    const { scenario, currentBall, runsScored } = match;
    const runsLeft = scenario.runsNeeded - runsScored;
    const ballsLeft = scenario.ballsRemaining - (currentBall - 1);

    const result = simulateBall(currentBall, runsLeft, ballsLeft);

    const p1Pred = match.player1.prediction!;
    const p2Pred = match.player2.prediction!;
    const p1Points = calculatePoints(p1Pred, result);
    const p2Points = calculatePoints(p2Pred, result);

    match.player1.score += p1Points;
    match.player2.score += p2Points;
    match.runsScored += result.runs;

    match.rounds.push({
      ball: currentBall,
      result,
      p1PredictionId: p1Pred,
      p2PredictionId: p2Pred,
      p1Points,
      p2Points,
    });

    // Emit ball result to both — each player sees THEIR own points
    this.io.to(match.player1.socketId).emit('ballResult', {
      ball: result.ball,
      outcome: result.outcome,
      runs: result.runs,
      isWicket: result.isWicket,
      commentary: result.commentary,
      myPoints: p1Points,
      opponentPoints: p2Points,
      opponentPredictionId: p2Pred,
      myScore: match.player1.score,
      opponentScore: match.player2.score,
    });

    this.io.to(match.player2.socketId).emit('ballResult', {
      ball: result.ball,
      outcome: result.outcome,
      runs: result.runs,
      isWicket: result.isWicket,
      commentary: result.commentary,
      myPoints: p2Points,
      opponentPoints: p1Points,
      opponentPredictionId: p1Pred,
      myScore: match.player2.score,
      opponentScore: match.player1.score,
    });

    if (currentBall >= TOTAL_BALLS) {
      this.finishMatch(match);
    } else {
      match.currentBall += 1;
      this.startPredictionPhase(match);
    }
  }

  private finishMatch(match: ActiveMatch) {
    const winner = determineWinner(match.player1.score, match.player2.score);

    const p1Winner = winner === 'player1';
    const p2Winner = winner === 'player2';

    this.io.to(match.player1.socketId).emit('gameEnd', {
      winner: p1Winner ? 'me' : p2Winner ? 'opponent' : 'draw',
      myFinalScore: match.player1.score,
      opponentFinalScore: match.player2.score,
    });

    this.io.to(match.player2.socketId).emit('gameEnd', {
      winner: p2Winner ? 'me' : p1Winner ? 'opponent' : 'draw',
      myFinalScore: match.player2.score,
      opponentFinalScore: match.player1.score,
    });

    // Persist to Supabase (fire-and-forget)
    saveMatchResult(match.matchId, match).catch(err =>
      console.error('[DB] Failed to save match:', err),
    );

    this.cleanup(match);
  }

  private cleanup(match: ActiveMatch) {
    if (match.predictionTimer) clearTimeout(match.predictionTimer);
    this.socketToMatch.delete(match.player1.socketId);
    this.socketToMatch.delete(match.player2.socketId);
    this.matches.delete(match.matchId);
  }
}
