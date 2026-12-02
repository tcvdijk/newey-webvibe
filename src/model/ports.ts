import { Vec } from '../geometry';

/**
 * Every station has 8 ports, numbered counter-clockwise (on screen) starting West:
 *   0 W, 1 SW, 2 S, 3 SE, 4 E, 5 NE, 6 N, 7 NW.
 * Port p points at angle p·45°, where angles are measured counter-clockwise from West
 * (see `angleOf`).
 */
export type Port = number;

export const PORT_COUNT = 8;
export const PORT_NAMES = ['W', 'SW', 'S', 'SE', 'E', 'NE', 'N', 'NW'];

const D = Math.SQRT1_2;
export const PORT_DIR: readonly Vec[] = [
  { x: -1, y: 0 },
  { x: -D, y: D },
  { x: 0, y: 1 },
  { x: D, y: D },
  { x: 1, y: 0 },
  { x: D, y: -D },
  { x: 0, y: -1 },
  { x: -D, y: -D },
];

export const opposite = (p: Port): Port => (p + 4) % 8;
export const portAngle = (p: Port): number => (p * Math.PI) / 4;

/** Angle of direction d, counter-clockwise from West, in [0, 2π). */
export function angleOf(d: Vec): number {
  return Math.PI - Math.atan2(d.y, d.x);
}

/** The port whose direction is closest to the given angle. */
export function angleToPort(angle: number): Port {
  const twoPi = 2 * Math.PI;
  return Math.floor((((angle + Math.PI / 8) % twoPi) + twoPi) % twoPi / (Math.PI / 4)) % 8;
}

/** The port at `from` that points most directly towards `to`. */
export function portToward(from: Vec, to: Vec): Port {
  return angleToPort(angleOf({ x: to.x - from.x, y: to.y - from.y }));
}

/** Smallest absolute difference between two angles. */
export function angleError(a: number, b: number): number {
  const diff = Math.abs(a - b) % (2 * Math.PI);
  return Math.min(diff, 2 * Math.PI - diff);
}

/** Signed shortest rotation (in ports) that takes `a` to `b`, in [-4, 3]. */
export function portDiff(a: Port, b: Port): number {
  return ((((b - a + 4) % 8) + 8) % 8) - 4;
}

/** Number of 45° steps between two ports (0..4). */
export function portDistance(a: Port, b: Port): number {
  return Math.min((((a - b) % 8) + 8) % 8, (((b - a) % 8) + 8) % 8);
}

/** Ports ordered by closeness to `p`: p, p+1, p-1, p+2, p-2, ... */
export function portsByCloseness(p: Port): Port[] {
  const out = [p];
  for (let i = 1; i < 8; i++) {
    const step = Math.ceil(i / 2);
    out.push(i % 2 === 1 ? (p + step) % 8 : (((p - step) % 8) + 8) % 8);
  }
  return out;
}
