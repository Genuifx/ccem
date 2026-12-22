/**
 * Physics and painting for the effort waveform. Framework-free: the React
 * component owns input and accessibility, this owns every moving pixel.
 *
 * Bars ahead of the needle rest as dots; as the needle passes, each bar's own
 * spring lifts it into a travelling wave whose height and pace grow with
 * depth. Changing level sends a ripple out from the needle.
 */
const BAR_PITCH = 5;
const BAR_WIDTH = 2.5;
const NEEDLE_WIDTH = 4;
const STEP = 1 / 120;
const RIPPLE_SPEED = 1.5;
const RIPPLE_LIFE = 0.9;

interface Spring {
  x: number;
  v: number;
}

export interface EffortWave {
  needle: Spring;
  bars: Spring[];
  phase: number;
  /** 0..1, how firmly the needle is being held. */
  grip: number;
  ripples: { origin: number; age: number; strength: number }[];
  carry: number;
}

export interface EffortWaveInput {
  /** Needle destination, 0..1. */
  target: number;
  dragging: boolean;
}

/** Bars are laid out so that every stop falls exactly on one of them. */
export function barCountFor(width: number, stopCount: number): number {
  const segments = Math.max(1, stopCount - 1);
  return Math.max(2, Math.round(width / BAR_PITCH / segments)) * segments + 1;
}

export function createEffortWave(barCount: number): EffortWave {
  return {
    needle: { x: 0, v: 0 },
    bars: Array.from({ length: barCount }, () => ({ x: 0, v: 0 })),
    phase: 0,
    grip: 0,
    ripples: [],
    carry: 0,
  };
}

/** Pulls a dragged position toward the nearest stop, like a soft detent. */
export function magnetize(fraction: number, stopCount: number): number {
  const segments = stopCount - 1;
  if (segments <= 0) return 0;
  const scaled = fraction * segments;
  const stop = Math.round(scaled);
  const offset = (scaled - stop) * 2;
  return (stop + (Math.sign(offset) * Math.abs(offset) ** 1.7) / 2) / segments;
}

export function sendRipple(wave: EffortWave, origin: number, strength: number) {
  wave.ripples.push({ origin, age: 0, strength });
  if (wave.ripples.length > 4) wave.ripples.shift();
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

function advance(spring: Spring, target: number, stiffness: number, damping: number) {
  spring.v += ((target - spring.x) * stiffness - spring.v * damping) * STEP;
  spring.x += spring.v * STEP;
}

/** Resting target of one bar: 0 is a dot, 1 is full height. */
function barTarget(wave: EffortWave, position: number, spacing: number): number {
  const lit = clamp01((wave.needle.x - position) / spacing + 1);
  const swellDistance = (position - wave.needle.x) / 0.09;
  const swell = Math.exp(-swellDistance * swellDistance) * wave.grip * 0.28;
  let ripple = 0;
  for (const { origin, age, strength } of wave.ripples) {
    const edge = (Math.abs(position - origin) - age * RIPPLE_SPEED) / 0.055;
    ripple += Math.exp(-edge * edge) * strength * (1 - age / RIPPLE_LIFE) ** 2;
  }
  // Shallow thought is a low murmur; deep thought is tall and finely textured.
  const envelope = 0.2 + 0.8 * position ** 1.15;
  const swing =
    0.5 * Math.sin(position * 24 - wave.phase) +
    0.3 * Math.sin(position * 67 - wave.phase * 1.6 + 1.3) +
    0.35 * position * Math.sin(position * 139 + wave.phase * 0.9);
  return lit * (envelope * (0.6 + 0.42 * swing) + swell) + ripple * (0.35 + 0.65 * lit);
}

export function stepEffortWave(wave: EffortWave, input: EffortWaveInput, elapsed: number) {
  // A background tab can hand us seconds at once; never simulate more than a beat.
  wave.carry += Math.min(elapsed, 0.05);
  const spacing = 1 / Math.max(1, wave.bars.length - 1);
  while (wave.carry >= STEP) {
    wave.carry -= STEP;
    wave.grip += ((input.dragging ? 1 : 0) - wave.grip) * STEP * 14;
    if (input.dragging) advance(wave.needle, input.target, 1600, 72);
    else advance(wave.needle, input.target, 320, 29);
    wave.phase += STEP * (1.3 + 3.1 * clamp01(wave.needle.x));
    for (const ripple of wave.ripples) ripple.age += STEP;
    wave.ripples = wave.ripples.filter((ripple) => ripple.age < RIPPLE_LIFE);
    wave.bars.forEach((bar, index) => {
      advance(bar, barTarget(wave, index * spacing, spacing), 380, 24);
    });
  }
}

/** Jump straight to the resting picture (used for reduced motion). */
export function settleEffortWave(wave: EffortWave, input: EffortWaveInput) {
  wave.needle = { x: input.target, v: 0 };
  wave.grip = 0;
  wave.ripples = [];
  const spacing = 1 / Math.max(1, wave.bars.length - 1);
  wave.bars.forEach((bar, index) => {
    bar.x = barTarget(wave, index * spacing, spacing);
    bar.v = 0;
  });
}

export interface EffortWavePaint {
  width: number;
  height: number;
  /** Side padding so the needle and its glow are never cut off. */
  inset: number;
  /** Bare HSL triplets, as stored in the theme tokens. */
  primary: string;
  foreground: string;
}

function capsule(
  ctx: CanvasRenderingContext2D, x: number, middle: number, width: number, height: number,
) {
  ctx.beginPath();
  ctx.roundRect(x - width / 2, middle - height / 2, width, height, width / 2);
  ctx.fill();
}

export function paintEffortWave(
  ctx: CanvasRenderingContext2D, wave: EffortWave, paint: EffortWavePaint,
) {
  const { width, height, inset, primary, foreground } = paint;
  const track = width - inset * 2;
  const middle = height / 2;
  const reach = height - 8;
  const needleX = inset + wave.needle.x * track;
  const spacing = 1 / Math.max(1, wave.bars.length - 1);
  ctx.clearRect(0, 0, width, height);

  // Fades out exactly at the canvas edge, so the glow never shows a cut.
  const radius = middle;
  const glow = ctx.createRadialGradient(needleX, middle, 0, needleX, middle, radius);
  glow.addColorStop(0, `hsl(${primary} / ${0.12 + 0.12 * clamp01(wave.needle.x) + 0.1 * wave.grip})`);
  glow.addColorStop(1, `hsl(${primary} / 0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  wave.bars.forEach((bar, index) => {
    const position = index * spacing;
    const x = inset + position * track;
    const lit = clamp01((wave.needle.x - position) / spacing + 1);
    const barHeight = BAR_WIDTH + clamp01(bar.x) * (reach - BAR_WIDTH);
    // Bars duck away under the needle so it always reads as one clean stroke.
    const clearance = clamp01((Math.abs(x - needleX) - 2.5) / 3);
    if (lit < 1) {
      ctx.fillStyle = `hsl(${foreground} / ${0.2 * (1 - lit) * clearance})`;
      capsule(ctx, x, middle, BAR_WIDTH, barHeight);
    }
    if (lit > 0) {
      // Crests burn brighter than troughs; the whole wave deepens to the right.
      const strength = clamp01(0.3 + 0.45 * position + 0.35 * bar.x);
      ctx.fillStyle = `hsl(${primary} / ${strength * lit * clearance})`;
      capsule(ctx, x, middle, BAR_WIDTH, barHeight);
    }
  });

  // The needle stretches along its height when it moves fast.
  const stretch = Math.min(1, Math.abs(wave.needle.v) / 5);
  ctx.fillStyle = `hsl(${primary})`;
  capsule(
    ctx, needleX, middle,
    NEEDLE_WIDTH + wave.grip * 1.5 - stretch * 1.2,
    reach - 2 + wave.grip * 4 + stretch * 4,
  );
}
