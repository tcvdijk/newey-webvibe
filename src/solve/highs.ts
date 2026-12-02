import highsLoader from 'highs';

type Highs = Awaited<ReturnType<typeof highsLoader>>;
type LoaderOptions = Parameters<typeof highsLoader>[0];

let highs: Highs | null = null;
let loaderOptions: LoaderOptions | undefined;

/** Load the HiGHS WebAssembly module. Must complete before any solve. */
export async function initSolver(options?: LoaderOptions): Promise<void> {
  loaderOptions = options;
  highs = await highsLoader(options);
}

/** A variable index into a LinearModel. */
export type Var = number;
/** A linear expression: list of (variable, coefficient) pairs. */
export type Expr = [Var, number][];

export interface SolveResult {
  /** True if a feasible solution was found (optimal, or best found within the time limit). */
  ok: boolean;
  status: string;
  objective: number;
  value(v: Var): number;
}

function fmt(c: number): string {
  if (!Number.isFinite(c)) throw new Error(`Non-finite coefficient ${c}`);
  const s = String(Number(c.toPrecision(12)));
  return s.includes('e') ? c.toFixed(12) : s;
}

/** Minimal builder for (mixed-integer) linear programs in CPLEX LP format. */
export class LinearModel {
  private lowers: number[] = [];
  private uppers: number[] = [];
  private binaries: Var[] = [];
  private objective = new Map<Var, number>();
  private rows: string[] = [];

  /** A continuous variable; by default free. */
  continuous(lb = -Infinity, ub = Infinity): Var {
    this.lowers.push(lb);
    this.uppers.push(ub);
    return this.lowers.length - 1;
  }

  binary(): Var {
    const v = this.continuous(0, 1);
    this.binaries.push(v);
    return v;
  }

  get numVars(): number {
    return this.lowers.length;
  }

  minimize(expr: Expr): void {
    for (const [v, c] of expr) this.objective.set(v, (this.objective.get(v) ?? 0) + c);
  }

  /** Add the constraint expr (sense) rhs. */
  constrain(expr: Expr, sense: '<=' | '>=' | '=', rhs: number): void {
    const merged = new Map<Var, number>();
    for (const [v, c] of expr) merged.set(v, (merged.get(v) ?? 0) + c);
    const terms = [...merged].filter(([, c]) => c !== 0);
    if (terms.length === 0) {
      const ok = sense === '<=' ? 0 <= rhs + 1e-9 : sense === '>=' ? 0 >= rhs - 1e-9 : Math.abs(rhs) < 1e-9;
      if (!ok) this.rows.push(` c${this.rows.length}: 0 x0 ${sense} ${fmt(rhs)}`);
      return;
    }
    this.rows.push(` c${this.rows.length}: ${this.formatExpr(terms)} ${sense} ${fmt(rhs)}`);
  }

  private formatExpr(terms: Expr): string {
    const parts: string[] = [];
    terms.forEach(([v, c], i) => {
      const sign = c < 0 ? '-' : '+';
      const term = `${fmt(Math.abs(c))} x${v}`;
      parts.push(i === 0 && c >= 0 ? term : `${sign} ${term}`);
      // keep lines short; LP format allows continuation lines
      if (i % 8 === 7) parts.push('\n  ');
    });
    return parts.join(' ');
  }

  toLP(): string {
    const obj = [...this.objective].filter(([, c]) => c !== 0);
    const out: string[] = ['Minimize', ` obj: ${obj.length ? this.formatExpr(obj) : '0 x0'}`, 'Subject To'];
    out.push(...this.rows);
    out.push('Bounds');
    for (let v = 0; v < this.numVars; v++) {
      const lo = this.lowers[v];
      const hi = this.uppers[v];
      if (lo === -Infinity && hi === Infinity) out.push(` x${v} free`);
      else if (lo === -Infinity) out.push(` -inf <= x${v} <= ${fmt(hi)}`);
      else if (hi === Infinity) out.push(` x${v} >= ${fmt(lo)}`);
      else out.push(` ${fmt(lo)} <= x${v} <= ${fmt(hi)}`);
    }
    if (this.binaries.length) {
      out.push('Binary');
      for (let i = 0; i < this.binaries.length; i += 16) {
        out.push(' ' + this.binaries.slice(i, i + 16).map((v) => `x${v}`).join(' '));
      }
    }
    out.push('End');
    return out.join('\n');
  }

  solve(options: { timeLimit?: number } = {}): SolveResult {
    if (!highs) throw new Error('Solver not initialised; call initSolver() first');
    if (this.numVars === 0) this.continuous(0, 0);
    let sol;
    try {
      sol = highs.solve(this.toLP(), {
        output_flag: false,
        time_limit: options.timeLimit ?? 60,
      });
    } catch (err) {
      // A failed solve can leave the WASM instance in a bad state: start a fresh one.
      highs = null;
      void initSolver(loaderOptions);
      throw err;
    }
    const status: string = sol.Status;
    const columns = sol.Columns as Record<string, { Primal?: number }>;
    const hasSolution =
      status === 'Optimal' ||
      ((status === 'Time limit reached' || status === 'Interrupted by user') &&
        Object.values(columns).some((c) => c.Primal !== undefined));
    return {
      ok: hasSolution,
      status,
      objective: hasSolution ? sol.ObjectiveValue : NaN,
      value: (v: Var) => columns[`x${v}`]?.Primal ?? 0,
    };
  }
}
