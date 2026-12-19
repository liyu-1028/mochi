export interface Needs {
  energy: number;
  curiosity: number;
  social: number;
  focusShield: number;
}

export interface Perception {
  now: number;
  hour: number;
  focused: boolean;
  idleMs: number | null;
  novelty: boolean;
  interacted: boolean;
  canRoam: boolean;
  hasMotion: boolean;
}

export type Goal = "quiet" | "observe" | "approach" | "nap" | "play" | "roam" | "welcome";
type Scores = Record<Exclude<Goal, "welcome">, number>;

const clamp = (value: number) => Math.max(0, Math.min(100, value));
const night = (hour: number) => hour < 6 || hour >= 23;
const awayThreshold = 5 * 60_000;

export function updateNeeds(
  previous: Needs,
  input: Perception,
  goal: Goal,
  seconds: number,
): Needs {
  const target = night(input.hour) ? 20 : 80;
  const energyRate = goal === "nap" ? 0.45 : (target - previous.energy) / 600 - 0.01;
  return {
    energy: clamp(previous.energy + energyRate * seconds - (input.interacted ? 2 : 0)),
    curiosity: clamp(
      previous.curiosity +
        (input.novelty ? 18 : 0) +
        (goal === "observe" || goal === "roam" ? -1.5 : 0.16) * seconds,
    ),
    social: clamp(
      previous.social - (input.interacted ? 40 : 0) + (goal === "approach" ? -1 : 0.09) * seconds,
    ),
    focusShield: input.focused ? 100 : clamp(previous.focusShield - seconds * 5),
  };
}

export function scoreGoals(needs: Needs, input: Perception): Scores {
  const away = input.idleMs !== null && input.idleMs >= awayThreshold;
  const { energy, curiosity, social, focusShield } = needs;
  return {
    quiet: 42 + focusShield * 0.5,
    observe: away ? 0 : curiosity,
    approach: away ? 0 : social - focusShield,
    nap: 80 - energy + (away ? 72 : 0),
    play: input.hasMotion && !away ? energy * 0.4 + curiosity * 0.4 : 0,
    roam: input.canRoam && !away ? curiosity * 0.5 + energy * 0.35 : 0,
  };
}

export class UtilityAI {
  needs: Needs;
  goal: Goal = "quiet";
  scores: Scores | null = null;
  private lastUpdate: number;
  private nextDecision: number;
  private since: number;
  private away = false;

  constructor(
    now: number,
    hour: number,
    private readonly random = Math.random,
  ) {
    this.lastUpdate = this.since = now;
    this.nextDecision = now + 12_000;
    this.needs = { energy: night(hour) ? 26 : 76, curiosity: 47, social: 26, focusShield: 0 };
  }

  private switchTo(goal: Goal, now: number): Goal | null {
    if (this.goal === goal) return null;
    this.goal = goal;
    this.since = now;
    return goal;
  }

  step(input: Perception): Goal | null {
    const { now } = input;
    const seconds = Math.max(0, Math.min(30, (now - this.lastUpdate) / 1000));
    if (now < this.lastUpdate) this.nextDecision = this.since = now;
    this.lastUpdate = now;
    this.needs = updateNeeds(this.needs, input, this.goal, seconds);
    const away = input.idleMs !== null && input.idleMs >= awayThreshold;
    const returned = this.away && input.idleMs !== null && !away;
    this.away = away;
    if (input.focused || input.interacted || this.needs.focusShield > 40) {
      this.nextDecision = now + 10_000;
      return this.switchTo("quiet", now);
    }
    if (returned) {
      this.nextDecision = now + 10_000;
      return this.switchTo("welcome", now);
    }
    if (now < this.nextDecision) return null;
    this.nextDecision = now + 10_000 + Math.floor(this.random() * 20_000);
    const scores = scoreGoals(this.needs, input);
    this.scores = scores;
    let best: keyof Scores = "quiet";
    for (const candidate of Object.keys(scores) as (keyof Scores)[]) {
      scores[candidate] += this.random() * 4;
      if (scores[candidate] > scores[best]) best = candidate;
    }
    if (this.goal !== "welcome" && !away && now - this.since < 60_000) {
      if (now - this.since < 10_000 || scores[best] < scores[this.goal] + 5) return null;
    }
    if (this.goal === best && best !== "quiet" && best !== "nap" && now - this.since >= 60_000) {
      return this.switchTo("quiet", now);
    }
    return this.switchTo(best, now);
  }
}
