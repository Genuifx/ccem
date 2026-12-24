import type { TeamTaskStatus } from '@/types/team';
import { combLayout, stripLayout, type HiveLayout, type HivePoint } from './hiveLayout';

export type HiveShape = 'strip' | 'comb';

export interface HiveCell {
  id: string;
  status: TeamTaskStatus;
  /** Its worker waits for an approval. */
  asking?: boolean;
}

interface Honey {
  status: TeamTaskStatus;
  level: number;
  speed: number;
  /** Seconds of work seen so far: honey rises quickly, then ever slower. */
  worked: number;
  /** 1 right after it filled, fading. */
  splash: number;
}

interface Bee {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** The task it works on; null once it flies off. */
  task: string | null;
  asleep: boolean;
  asking: boolean;
  seed: number;
  facing: number;
  /** Seconds since it had nothing left to do. */
  leaving: number;
}

const COLOR_VARS = ['wall', 'cell', 'honey', 'honey-deep', 'honey-shine', 'lid', 'failed', 'ask', 'ring'] as const;
type HiveColor = (typeof COLOR_VARS)[number];

const TAU = Math.PI * 2;
const HEADROOM = 17;

const goalOf = (cell: Honey) => {
  switch (cell.status) {
    case 'done': return 1;
    case 'running': return 0.16 + 0.6 * (1 - Math.exp(-cell.worked / 22));
    case 'interrupted': return Math.max(0.35, Math.min(cell.level, 0.6));
    default: return 0;
  }
};

/**
 * A swarm as a honeycomb: a cell per task, a bee per worker. Bees fly on
 * springs, so a finished task sends its bee on to the next in one curve.
 * It draws only while something moves.
 */
export class HiveScene {
  private readonly context: CanvasRenderingContext2D;
  /** Cells at rest, so that a frame only pays for the few that move. */
  private readonly rest = document.createElement('canvas');
  private restStale = true;
  private cells: HiveCell[] = [];
  private honey = new Map<string, Honey>();
  private bees: Bee[] = [];
  private layout: HiveLayout = { radius: 0, centers: [] };
  private width = 0;
  private height = 0;
  private scale = 1;
  private frame = 0;
  private last = 0;
  private time = 0;
  private pointer: HivePoint | null = null;
  private hovered: string | null = null;
  private current: string | null = null;
  private colors = {} as Record<HiveColor, string>;
  private readonly theme = new MutationObserver(() => {
    this.readColors();
    this.touch();
  });

  constructor(private readonly canvas: HTMLCanvasElement, private readonly shape: HiveShape, private readonly still: boolean) {
    this.context = canvas.getContext('2d')!;
    this.readColors();
    this.theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.theme.disconnect();
  }

  resize(width: number, height: number) {
    if (width === this.width && height === this.height) return;
    [this.width, this.height] = [width, height];
    this.scale = Math.min(3, window.devicePixelRatio || 1);
    for (const surface of [this.canvas, this.rest]) {
      surface.width = Math.round(width * this.scale);
      surface.height = Math.round(height * this.scale);
    }
    this.arrange();
    this.assignBees();
    this.touch();
  }

  setCells(cells: HiveCell[], current: string | null) {
    const recount = cells.length !== this.cells.length;
    const first = this.honey.size === 0;
    this.cells = cells;
    this.current = current;
    const next = new Map<string, Honey>();
    for (const cell of cells) {
      const old = this.honey.get(cell.id);
      if (!old) {
        const fresh: Honey = { status: cell.status, level: 0, speed: 0, worked: 0, splash: 0 };
        // Opening a swarm that is under way shows where it stands at once.
        if (first || this.still) fresh.level = goalOf(fresh);
        next.set(cell.id, fresh);
      } else {
        if (cell.status === 'done' && old.status !== 'done') old.splash = 1;
        if (cell.status === 'running' && old.status !== 'running') old.worked = 0;
        old.status = cell.status;
        next.set(cell.id, old);
      }
    }
    this.honey = next;
    if (recount) this.arrange();
    this.assignBees();
    this.touch();
  }

  setPointer(point: HivePoint | null) {
    this.pointer = point;
    const id = point ? this.cellAt(point) : null;
    if (id !== this.hovered) {
      this.hovered = id;
      this.touch();
    }
    return id;
  }

  cellAt(point: HivePoint): string | null {
    let best: string | null = null;
    let reach = this.layout.radius;
    this.layout.centers.forEach((center, at) => {
      const distance = Math.hypot(center.x - point.x, center.y - point.y);
      if (distance < reach) {
        reach = distance;
        best = this.cells[at]?.id ?? null;
      }
    });
    return best;
  }

  private readColors() {
    const style = getComputedStyle(document.documentElement);
    for (const name of COLOR_VARS) this.colors[name] = style.getPropertyValue(`--hive-${name}`).trim() || '#999';
  }

  private touch() {
    this.restStale = true;
    if (!this.frame && this.width > 0) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  }

  private arrange() {
    if (this.width === 0 || this.cells.length === 0) return;
    this.layout = this.shape === 'strip'
      ? stripLayout(this.cells.length, this.width, this.height, HEADROOM)
      : combLayout(this.cells.length, this.width, this.height, 20);
  }

  private centerOf(id: string): HivePoint | null {
    const at = this.cells.findIndex((cell) => cell.id === id);
    return this.layout.centers[at] ?? null;
  }

  private assignBees() {
    if (this.width === 0) return;
    const posts = new Map(this.cells.filter((cell) => cell.status === 'running' || cell.status === 'interrupted').map((cell) => [cell.id, cell]));
    const taken = new Set<string>();
    const free: Bee[] = [];
    for (const bee of this.bees) {
      const post = bee.task ? posts.get(bee.task) : undefined;
      if (post) taken.add(post.id);
      else free.push(bee);
    }
    for (const post of posts.values()) {
      if (!taken.has(post.id)) {
        const center = this.centerOf(post.id)!;
        free.sort((a, b) => Math.hypot(a.x - center.x, a.y - center.y) - Math.hypot(b.x - center.x, b.y - center.y));
        const bee = free.shift() ?? this.hatch(center);
        bee.task = post.id;
        bee.leaving = 0;
        if (!this.bees.includes(bee)) this.bees.push(bee);
      }
    }
    for (const bee of free) bee.task = null;
    for (const bee of this.bees) {
      const post = bee.task ? posts.get(bee.task) : undefined;
      bee.asleep = post?.status === 'interrupted';
      bee.asking = Boolean(post?.asking);
    }
  }

  private hatch(center: HivePoint): Bee {
    const side = Math.random() < 0.5 ? -1 : 1;
    const home = this.still ? center : { x: this.width / 2 + side * (this.width / 2 + 16), y: Math.random() * this.height * 0.4 };
    return { ...home, vx: -side * 60, vy: 0, task: null, asleep: false, asking: false, seed: Math.random() * 100, facing: -side, leaving: 0 };
  }

  private readonly tick = (now: number) => {
    this.frame = 0;
    const step = Math.min(0.04, (now - this.last) / 1000);
    this.last = now;
    this.time += step;
    let moving = false;

    for (const cell of this.honey.values()) {
      if (cell.status === 'running') cell.worked += step;
      const goal = goalOf(cell);
      if (this.still) {
        cell.level = goal;
        cell.splash = 0;
        continue;
      }
      const before = cell.level;
      cell.speed += ((goal - cell.level) * 38 - cell.speed * 8.5) * step;
      cell.level += cell.speed * step;
      cell.splash = Math.max(0, cell.splash - step * 0.9);
      if (cell.splash > 0 || Math.abs(cell.level - goal) > 0.004 || Math.abs(cell.level - before) > 0.0006) {
        moving = true;
        this.restStale = true;
      } else {
        cell.level = goal;
        if (cell.speed !== 0) this.restStale = true;
        cell.speed = 0;
      }
    }
    for (const bee of this.bees) this.fly(bee, step);
    this.bees = this.bees.filter((bee) => bee.task || (!this.still && bee.leaving < 4 && bee.y > -30 && bee.x > -40 && bee.x < this.width + 40));
    moving ||= this.bees.some((bee) => !bee.asleep || Math.abs(bee.vx) + Math.abs(bee.vy) > 0.5);

    this.draw();
    if (moving && !this.still) this.frame = requestAnimationFrame(this.tick);
  };

  private fly(bee: Bee, step: number) {
    const { radius } = this.layout;
    const center = bee.task ? this.centerOf(bee.task) : null;
    let target: HivePoint;
    let [pull, drag] = [26, 6.2];
    if (center) {
      const t = this.time + bee.seed;
      const roam = bee.asleep ? 0 : radius * 0.55;
      // Three speeds that never meet: it pokes about without a visible loop.
      target = {
        x: center.x + (Math.sin(t * 1.3) + Math.sin(t * 2.9 + 1) * 0.5) * roam * 0.6,
        y: center.y - radius * (bee.asleep ? 0.05 : 0.35) + Math.sin(t * 2.1 + 2) * roam * 0.45 - (bee.asking ? radius * 0.5 : 0),
      };
      if (this.still) {
        [bee.x, bee.y] = [target.x, target.y];
        return;
      }
    } else {
      // A lap of honour, then off.
      bee.leaving += step;
      const turn = bee.leaving * 4.6 + bee.seed;
      target = bee.leaving < 1.9
        ? { x: this.width / 2 + Math.cos(turn) * this.width * 0.3, y: this.height * 0.42 + Math.sin(turn) * this.height * 0.3 }
        : { x: bee.x + bee.facing * 160, y: -80 };
      [pull, drag] = [14, 3.6];
    }
    const dx = target.x - bee.x;
    const dy = target.y - bee.y;
    const far = Math.hypot(dx, dy);
    if (bee.asleep && far < 0.8 && Math.hypot(bee.vx, bee.vy) < 6) {
      Object.assign(bee, target, { vx: 0, vy: 0 });
      return;
    }
    // A long way off, it swings out sideways and cruises instead of snapping over.
    const swing = Math.min(1, far / 90) * Math.sin(this.time * 3 + bee.seed) * 260;
    const hold = far > 70 ? 70 / far : 1;
    bee.vx += (dx * hold * pull - (dy / (far || 1)) * swing - bee.vx * drag) * step;
    bee.vy += (dy * hold * pull + (dx / (far || 1)) * swing - bee.vy * drag) * step;
    if (this.pointer && !bee.asleep) {
      const away = Math.hypot(bee.x - this.pointer.x, bee.y - this.pointer.y);
      if (away < 34 && away > 0.1) {
        bee.vx += ((bee.x - this.pointer.x) / away) * (34 - away) * 90 * step;
        bee.vy += ((bee.y - this.pointer.y) / away) * (34 - away) * 90 * step;
      }
    }
    bee.x += bee.vx * step;
    bee.y += bee.vy * step;
    if (Math.abs(bee.vx) > 9) bee.facing += (Math.sign(bee.vx) - bee.facing) * Math.min(1, step * 9);
  }

  private draw() {
    const { context, width, height, scale } = this;
    const alive = (honey: Honey) => honey.status === 'running' || honey.splash > 0 || Math.abs(honey.speed) > 0.001;
    if (this.restStale) {
      const rest = this.rest.getContext('2d')!;
      rest.setTransform(scale, 0, 0, scale, 0, 0);
      rest.clearRect(0, 0, width, height);
      this.cells.forEach((cell, at) => {
        const honey = this.honey.get(cell.id)!;
        if (!alive(honey)) this.drawCell(rest, honey, this.layout.centers[at]!);
      });
      this.restStale = false;
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    context.drawImage(this.rest, 0, 0);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    this.cells.forEach((cell, at) => {
      const honey = this.honey.get(cell.id)!;
      const center = this.layout.centers[at]!;
      if (alive(honey)) this.drawCell(context, honey, center);
      if (cell.id === this.hovered || cell.id === this.current) {
        this.hexagon(context, center, this.layout.radius * 0.94);
        context.strokeStyle = this.colors.ring;
        context.lineWidth = cell.id === this.current ? 2.2 : 1.6;
        context.stroke();
      }
    });
    for (const bee of this.bees) this.drawBee(bee);
  }

  private hexagon(context: CanvasRenderingContext2D, center: HivePoint, radius: number) {
    // Soft corners, as wax has.
    const corner = radius * 0.2;
    const point = (at: number) => ({ x: center.x + radius * Math.sin((TAU * at) / 6), y: center.y - radius * Math.cos((TAU * at) / 6) });
    context.beginPath();
    const start = { x: (point(0).x + point(1).x) / 2, y: (point(0).y + point(1).y) / 2 };
    context.moveTo(start.x, start.y);
    for (let at = 1; at <= 6; at += 1) {
      const [a, b] = [point(at), point(at + 1)];
      context.arcTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2, corner);
    }
    context.closePath();
  }

  private drawCell(context: CanvasRenderingContext2D, honey: Honey, center: HivePoint) {
    const { colors } = this;
    const pop = honey.splash > 0 ? 1 + Math.sin(honey.splash * Math.PI) * 0.13 * honey.splash : 1;
    const radius = this.layout.radius * pop;
    const inner = radius * (this.layout.radius < 7 ? 0.86 : 0.88);
    this.hexagon(context, center, radius * 1.02);
    context.fillStyle = colors.wall;
    context.fill();
    this.hexagon(context, center, inner);
    context.fillStyle = honey.status === 'failed' ? colors.failed : honey.status === 'skipped' || honey.status === 'cancelled' ? colors.lid : colors.cell;
    context.fill();

    if (honey.status === 'failed' && radius > 5) {
      context.beginPath();
      context.moveTo(center.x - inner * 0.1, center.y - inner * 0.72);
      for (const [x, y] of [[0.16, -0.25], [-0.18, 0.05], [0.12, 0.32], [-0.04, 0.72]] as const) context.lineTo(center.x + inner * x, center.y + inner * y);
      context.strokeStyle = 'rgb(255 255 255 / 0.8)';
      context.lineWidth = Math.max(1, radius * 0.09);
      context.lineJoin = 'round';
      context.stroke();
    }
    if (honey.level <= 0.01) return;

    context.save();
    this.hexagon(context, center, inner);
    context.clip();
    const top = center.y + inner - inner * 2 * Math.min(1.08, honey.level);
    const wave = honey.status === 'running' ? inner * 0.07 + Math.min(inner * 0.16, Math.abs(honey.speed) * inner * 0.3) : honey.splash * inner * 0.2;
    const fill = context.createLinearGradient(0, center.y - inner, 0, center.y + inner);
    fill.addColorStop(0, colors.honey);
    fill.addColorStop(1, colors['honey-deep']);
    context.fillStyle = fill;
    if (honey.status === 'interrupted') context.globalAlpha = 0.55;
    context.beginPath();
    context.moveTo(center.x - inner, center.y + inner);
    for (let at = 0; at <= 8; at += 1) {
      const x = -1 + at / 4;
      context.lineTo(center.x + x * inner, top + Math.sin(this.time * 3.4 + x * 3 + center.x) * wave);
    }
    context.lineTo(center.x + inner, center.y + inner);
    context.fill();
    if (radius > 5.5 && honey.level > 0.85) {
      context.beginPath();
      context.arc(center.x, center.y, inner * 0.62, Math.PI * 1.02, Math.PI * 1.4);
      context.strokeStyle = colors['honey-shine'];
      context.lineWidth = inner * 0.17;
      context.lineCap = 'round';
      context.stroke();
    }
    context.restore();
  }

  private drawBee(bee: Bee) {
    const { context } = this;
    // Big enough to have a face, whatever size its cells are.
    const size = Math.max(6.2, Math.min(13, this.layout.radius * 0.62));
    const tilt = Math.max(-0.5, Math.min(0.5, bee.vy * 0.0035 + Math.abs(bee.vx) * 0.0016));
    context.save();
    context.translate(bee.x, bee.y);
    context.save();
    context.scale(Math.abs(bee.facing) < 0.25 ? 0.25 * (Math.sign(bee.facing) || 1) : bee.facing, 1);
    context.rotate(tilt);

    // A 13 Hz flap still reads as wings at 60 frames a second.
    const beat = bee.asleep || this.still ? 0.35 : 0.74 + 0.26 * Math.sin((this.time + bee.seed) * 82);
    for (const [lean, lift] of [[-0.55, 0.92], [-0.1, 1]] as const) {
      context.save();
      context.translate(-size * 0.05, -size * 0.55);
      context.rotate(lean + (bee.asleep ? -0.7 : 0));
      context.beginPath();
      context.ellipse(0, -size * 0.66 * beat, size * 0.46, size * 0.84 * beat * lift, 0, 0, TAU);
      context.fillStyle = 'rgb(255 255 255 / 0.82)';
      context.strokeStyle = 'rgb(70 60 50 / 0.55)';
      context.lineWidth = size * 0.07;
      context.fill();
      context.stroke();
      context.restore();
    }
    const ink = '#2E2A28';
    context.beginPath();
    context.moveTo(-size * 0.9, -size * 0.12);
    context.lineTo(-size * 1.22, 0);
    context.lineTo(-size * 0.9, size * 0.14);
    context.fillStyle = ink;
    context.fill();
    const body = new Path2D();
    body.ellipse(0, 0, size, size * 0.72, 0, 0, TAU);
    context.fillStyle = '#FFC93C';
    context.fill(body);
    context.save();
    context.clip(body);
    context.fillStyle = ink;
    context.fillRect(-size * 0.62, -size, size * 0.3, size * 2);
    context.fillRect(-size * 0.1, -size, size * 0.28, size * 2);
    context.restore();
    context.strokeStyle = ink;
    context.lineWidth = size * 0.1;
    context.stroke(body);
    context.lineCap = 'round';
    context.beginPath();
    context.moveTo(size * 0.62, -size * 0.52);
    context.quadraticCurveTo(size * 0.74, -size * 1.05, size * 1.02, -size * 1.02);
    context.stroke();
    context.beginPath();
    if (bee.asleep) {
      context.arc(size * 0.56, -size * 0.1, size * 0.14, 0.15 * Math.PI, 0.85 * Math.PI);
      context.stroke();
    } else {
      context.arc(size * 0.56, -size * 0.1, size * 0.13, 0, TAU);
      context.fillStyle = ink;
      context.fill();
    }
    context.beginPath();
    context.arc(size * 0.42, size * 0.24, size * 0.13, 0, TAU);
    context.fillStyle = 'rgb(255 110 120 / 0.75)';
    context.fill();
    context.restore();

    if (bee.asking) {
      const bob = Math.sin(this.time * 7) * size * 0.08;
      context.translate(size * 0.9, -size * 1.55 + bob);
      context.beginPath();
      context.arc(0, 0, size * 0.72, 0, TAU);
      context.fillStyle = this.colors.ask;
      context.fill();
      context.fillStyle = '#fff';
      context.fillRect(-size * 0.09, -size * 0.4, size * 0.18, size * 0.45);
      context.beginPath();
      context.arc(0, size * 0.3, size * 0.12, 0, TAU);
      context.fill();
    }
    context.restore();
  }
}
