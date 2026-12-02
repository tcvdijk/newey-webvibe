import { Rect, Vec } from '../geometry';

/** Viewport transform: screen = world × scale + offset. */
export class View {
  scale = 1;
  offset: Vec = { x: 0, y: 0 };

  toScreen(p: Vec): Vec {
    return { x: p.x * this.scale + this.offset.x, y: p.y * this.scale + this.offset.y };
  }

  toWorld(p: Vec): Vec {
    return { x: (p.x - this.offset.x) / this.scale, y: (p.y - this.offset.y) / this.scale };
  }

  /** Zoom by `factor` keeping the screen point `at` fixed. */
  zoomAt(at: Vec, factor: number): void {
    const w = this.toWorld(at);
    this.scale = Math.min(50, Math.max(0.005, this.scale * factor));
    this.offset = { x: at.x - w.x * this.scale, y: at.y - w.y * this.scale };
  }

  panBy(dx: number, dy: number): void {
    this.offset = { x: this.offset.x + dx, y: this.offset.y + dy };
  }

  /** Fit a world rectangle into a screen area of the given size with a 5% margin. */
  fit(r: Rect, width: number, height: number): void {
    const w = Math.max(r.maxX - r.minX, 1);
    const h = Math.max(r.maxY - r.minY, 1);
    this.scale = Math.min((0.9 * width) / w, (0.9 * height) / h);
    this.offset = {
      x: width / 2 - ((r.minX + r.maxX) / 2) * this.scale,
      y: height / 2 - ((r.minY + r.maxY) / 2) * this.scale,
    };
  }

  /** Whether any of the points is inside the screen area. */
  anyVisible(points: Iterable<Vec>, width: number, height: number): boolean {
    for (const p of points) {
      const s = this.toScreen(p);
      if (s.x >= 0 && s.y >= 0 && s.x <= width && s.y <= height) return true;
    }
    return false;
  }
}
