import { BallOutcome, BallResult } from './scenarios';

export const POINTS_EXACT = 100;
export const POINTS_NEAR  = 30;

const EXACT: Record<string, BallOutcome[]> = {
  dot:      ['dot'],
  single:   ['single', 'double', 'triple'],
  boundary: ['four'],
  six:      ['six'],
  wicket:   ['wicket'],
  extra:    ['wide', 'no_ball'],
};

const NEAR: Record<string, BallOutcome[]> = {
  dot:      ['single', 'wide', 'no_ball'],
  single:   ['dot', 'double'],
  boundary: ['triple', 'double'],
  six:      ['four'],
  wicket:   [],
  extra:    ['dot'],
};

export function calculatePoints(predictionId: string, result: BallResult): number {
  if (EXACT[predictionId]?.includes(result.outcome)) return POINTS_EXACT;
  if (NEAR[predictionId]?.includes(result.outcome))  return POINTS_NEAR;
  return 0;
}

export function determineWinner(
  p1Score: number,
  p2Score: number,
): 'player1' | 'player2' | 'draw' {
  if (p1Score > p2Score) return 'player1';
  if (p2Score > p1Score) return 'player2';
  return 'draw';
}
