/** Collects table names and hands them over once per frame (or per sync pass). */
export class ChangeCoalescer {
  private readonly pending = new Set<string>();
  private cancel: (() => void) | null = null;

  constructor(
    private readonly flush: (tables: string[]) => void,
    private readonly schedule: (run: () => void) => () => void = defaultSchedule,
  ) {}

  add(tables: readonly string[]): void {
    if (tables.length === 0) return;
    for (const table of tables) this.pending.add(table);
    this.cancel ??= this.schedule(() => this.flushNow());
  }

  /** Emits what is pending now. */
  flushNow(): void {
    this.cancel?.();
    this.cancel = null;
    if (this.pending.size === 0) return;
    const tables = [...this.pending];
    this.pending.clear();
    this.flush(tables);
  }

  /** Drops what is pending without emitting it. */
  dispose(): void {
    this.cancel?.();
    this.cancel = null;
    this.pending.clear();
  }
}

/** A frame in a window, a short timeout elsewhere (workers, Node). */
function defaultSchedule(run: () => void): () => void {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(run);
    return () => cancelAnimationFrame(id);
  }
  const id = setTimeout(run, 16);
  return () => clearTimeout(id);
}
