export interface HivePoint {
  x: number;
  y: number;
}

export interface HiveLayout {
  /** Centre to corner of a cell; cells stand on a point. */
  radius: number;
  centers: HivePoint[];
}

const ROOT3 = Math.sqrt(3);

/** A comb growing out of the bottom edge, filled column by column: progress reads left to right. */
export function stripLayout(count: number, width: number, height: number, headroom: number): HiveLayout {
  let best = { radius: 0, rows: 1 };
  // Two rows already read as a comb, one only as a chain.
  for (let rows = count > 5 ? 2 : 1; rows <= 5; rows += 1) {
    const columns = Math.ceil(count / rows);
    // The lowest row sinks half a radius into the edge.
    const radius = Math.min((height - headroom) / (1.5 * rows), width / (ROOT3 * (columns + (rows > 1 ? 0.5 : 0))), 16);
    if (radius > best.radius + 0.01) best = { radius, rows };
  }
  const { radius, rows } = best;
  return {
    radius,
    centers: Array.from({ length: count }, (_, at) => {
      const row = at % rows;
      return {
        x: ROOT3 * radius * (Math.floor(at / rows) + 0.5 + (row % 2) / 2),
        y: height - radius * (0.5 + 1.5 * row),
      };
    }),
  };
}

const TURNS = [[-1, 1], [-1, 0], [0, -1], [1, -1], [1, 0], [0, 1]] as const;

/** A round comb grown from its middle, as bees build one. */
export function combLayout(count: number, width: number, height: number, pad: number): HiveLayout {
  const cells: Array<[number, number]> = [[0, 0]];
  for (let ring = 1; cells.length < count; ring += 1) {
    let [q, r] = [ring, 0];
    for (const [dq, dr] of TURNS) {
      for (let step = 0; step < ring && cells.length < count; step += 1) {
        cells.push([q, r]);
        q += dq;
        r += dr;
      }
    }
  }
  const flat = cells.slice(0, count).map(([q, r]) => ({ x: ROOT3 * (q + r / 2), y: 1.5 * r }));
  const xs = flat.map((point) => point.x);
  const ys = flat.map((point) => point.y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const radius = Math.min((width - pad * 2) / (right - left + ROOT3), (height - pad * 2) / (bottom - top + 2), 27);
  return {
    radius,
    centers: flat.map((point) => ({
      x: width / 2 + (point.x - (left + right) / 2) * radius,
      y: height / 2 + (point.y - (top + bottom) / 2) * radius,
    })),
  };
}
