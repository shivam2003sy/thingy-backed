export type BallOutcome =
  | 'dot' | 'wide' | 'no_ball' | 'single' | 'double' | 'triple' | 'four' | 'six' | 'wicket';

export interface MatchScenario {
  id: string;
  category: string;
  title: string;
  context: string;
  battingTeam: string;
  bowlingTeam: string;
  battingTeamColor: string;
  bowlingTeamColor: string;
  runsNeeded: number;
  ballsRemaining: number;
  wicketsLeft: number;
  strikerName: string;
  bowlerName: string;
  overNumber: number;
}

export interface BallResult {
  ball: number;
  outcome: BallOutcome;
  runs: number;
  isWicket: boolean;
  commentary: string;
}

const COMMENTARIES: Record<string, string[]> = {
  dot:     ['Defended back!', 'Good length, played out.', 'Dot ball! Pressure builds.', 'Tight line, no room.'],
  single:  ['Worked away for a single.', 'Quick single taken!', 'Pushed into the gap, one run.'],
  double:  ['Two good ones taken!', 'Running between the wickets — 2 runs!'],
  triple:  ['Three! Great running between the wickets!'],
  four:    ['FOUR! Cracking shot!', 'Races away to the boundary!', 'Through the covers for FOUR!', 'Clipped fine for FOUR!'],
  six:     ['SIX!! MASSIVE HIT!', "That's gone MILES! SIX!", 'Maximum! Clean hit over long-on!', 'INTO THE STANDS! SIX!'],
  wicket:  ['WICKET! Big breakthrough!', 'OUT! The crowd goes wild!', 'CAUGHT! Drama in the middle!', 'BOWLED HIM!'],
  wide:    ['Wide down the leg side.', 'Too wide outside off, called.'],
  no_ball: ['No ball! Free hit coming!', 'Overstepped! No ball called!'],
};

const RUNS_MAP: Record<BallOutcome, number> = {
  dot: 0, wide: 1, no_ball: 1, single: 1, double: 2, triple: 3, four: 4, six: 6, wicket: 0,
};

export function simulateBall(ballNumber: number, runsNeeded: number, ballsLeft: number): BallResult {
  const rrr = ballsLeft > 0 ? runsNeeded / ballsLeft : 0;

  let weights: Record<string, number>;
  if (rrr > 18) {
    weights = { dot: 8, wide: 6, single: 10, double: 4, four: 22, six: 34, wicket: 16 };
  } else if (rrr > 12) {
    weights = { dot: 12, wide: 6, single: 16, double: 6, four: 28, six: 20, wicket: 12 };
  } else if (rrr > 8) {
    weights = { dot: 15, wide: 7, single: 26, double: 10, four: 22, six: 12, wicket: 8 };
  } else {
    weights = { dot: 22, wide: 8, single: 32, double: 14, four: 14, six: 5, wicket: 5 };
  }

  const outcomes = Object.keys(weights) as BallOutcome[];
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  let rand = Math.random() * total;
  let outcome: BallOutcome = 'dot';

  for (const o of outcomes) {
    rand -= weights[o];
    if (rand <= 0) { outcome = o; break; }
  }

  const commentaryList = COMMENTARIES[outcome] ?? ['Ball played.'];
  return {
    ball: ballNumber,
    outcome,
    runs: RUNS_MAP[outcome],
    isWicket: outcome === 'wicket',
    commentary: commentaryList[Math.floor(Math.random() * commentaryList.length)],
  };
}

export const SCENARIOS: Omit<MatchScenario, 'id'>[] = [
  {
    category: 'last_over',
    title: '🔥 Last Over Thriller',
    context: 'CSK needs 14 off last over',
    battingTeam: 'CSK', bowlingTeam: 'MI',
    battingTeamColor: '#FFDD00', bowlingTeamColor: '#005DA0',
    runsNeeded: 14, ballsRemaining: 6, wicketsLeft: 3,
    strikerName: 'MS Dhoni', bowlerName: 'J Bumrah', overNumber: 20,
  },
  {
    category: 'chase_control',
    title: '🏏 Chase Control',
    context: 'RCB needs 28 off 12',
    battingTeam: 'RCB', bowlingTeam: 'KKR',
    battingTeamColor: '#D00027', bowlingTeamColor: '#6B46C1',
    runsNeeded: 28, ballsRemaining: 12, wicketsLeft: 5,
    strikerName: 'V Kohli', bowlerName: 'S Narine', overNumber: 19,
  },
  {
    category: 'super_over',
    title: '⚡ SUPER OVER!',
    context: 'Super Over — anything can happen',
    battingTeam: 'SRH', bowlingTeam: 'DC',
    battingTeamColor: '#F97316', bowlingTeamColor: '#0033CC',
    runsNeeded: 13, ballsRemaining: 6, wicketsLeft: 2,
    strikerName: 'H Pandya', bowlerName: 'A Nortje', overNumber: 21,
  },
  {
    category: 'powerplay',
    title: '💨 Powerplay Special',
    context: 'MI smashing it in powerplay',
    battingTeam: 'MI', bowlingTeam: 'CSK',
    battingTeamColor: '#005DA0', bowlingTeamColor: '#FFDD00',
    runsNeeded: 0, ballsRemaining: 6, wicketsLeft: 10,
    strikerName: 'R Sharma', bowlerName: 'D Chahar', overNumber: 3,
  },
  {
    category: 'new_batsman',
    title: '🆕 New Man In',
    context: 'Wicket! New batsman on strike',
    battingTeam: 'KKR', bowlingTeam: 'RCB',
    battingTeamColor: '#6B46C1', bowlingTeamColor: '#D00027',
    runsNeeded: 22, ballsRemaining: 9, wicketsLeft: 4,
    strikerName: 'S Iyer', bowlerName: 'M Siraj', overNumber: 18,
  },
];

export function getRandomScenario(): MatchScenario {
  const base = SCENARIOS[Math.floor(Math.random() * SCENARIOS.length)];
  return { ...base, id: `scenario_${Date.now()}` };
}
