export class ProceduralLifeController {
  private elapsed = 0;
  private strength = 0;
  private nextBlink: number;
  private nextGlance = 0;
  private targetX = 0;
  private targetY = 0;
  private glanceX = 0;
  private glanceY = 0;

  blink = 0;
  breath = 0;
  sway = 0;
  gazeX = 0;
  gazeY = 0;

  constructor(private readonly random = Math.random) {
    this.nextBlink = 1 + random() * 2;
  }

  step(delta: number, enabled: boolean, amplitude: number) {
    this.nextBlink -= delta;
    const blinkDuration = 0.16;
    if (this.nextBlink <= -blinkDuration) {
      this.nextBlink += enabled ? 2.4 + this.random() * 2.4 : 3.6;
    }
    this.blink = this.nextBlink < 0 ? Math.sin((-this.nextBlink * Math.PI) / blinkDuration) : 0;

    if (!enabled || amplitude === 0) {
      this.strength = this.breath = this.sway = this.gazeX = this.gazeY = 0;
      return;
    }

    this.elapsed += delta;
    this.strength += (amplitude - this.strength) * (1 - Math.exp(-delta * 5));
    const seconds = this.elapsed;
    const phase = seconds * 1.48 + 0.22 * Math.sin(seconds * 0.53);
    this.breath = Math.sin(phase) * this.strength;
    this.sway = (0.7 * Math.sin(seconds * 0.64) + 0.3 * Math.sin(seconds * 0.31)) * this.strength;

    this.nextGlance -= delta;
    if (this.nextGlance <= 0) {
      this.nextGlance = 0.65 + 1.65 * this.random();
      this.targetX = (this.random() - 0.5) * 0.12;
      this.targetY = (this.random() - 0.5) * 0.06;
    }
    const follow = 1 - Math.exp(-delta * 28);
    this.glanceX += (this.targetX - this.glanceX) * follow;
    this.glanceY += (this.targetY - this.glanceY) * follow;
    this.gazeX = this.glanceX * this.strength;
    this.gazeY = this.glanceY * this.strength;
  }
}
