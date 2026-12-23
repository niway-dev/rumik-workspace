import { getDocumentSize, jsonToConvex, type Value } from "convex/values";

export type Reads = { docs: number; bytes: number };

/**
 * Runs `run` and counts the documents and bytes it reads from the database, by wrapping the
 * syscall `convex-test` serves reads through (`get`, query iteration and `paginate`). Call it after
 * `convexTest()`, which installs `globalThis.Convex`.
 */
export async function countReads<T>(run: () => Promise<T>): Promise<{ result: T; reads: Reads }> {
  const convex = (globalThis as unknown as { Convex: object }).Convex;
  const original = Object.getOwnPropertyDescriptor(convex, "asyncSyscall")!;
  const reads: Reads = { docs: 0, bytes: 0 };
  const count = (doc: unknown) => {
    if (doc === null || doc === undefined) return;
    reads.docs += 1;
    reads.bytes += getDocumentSize(jsonToConvex(doc as never) as Record<string, Value>);
  };
  Object.defineProperty(convex, "asyncSyscall", {
    configurable: true,
    enumerable: true,
    get() {
      const inner = original.get!.call(convex) as (op: string, args: string) => Promise<string>;
      return async (op: string, args: string) => {
        const out = await inner(op, args);
        if (op === "1.0/get") count(JSON.parse(out));
        if (op === "1.0/queryStreamNext") {
          const { value, done } = JSON.parse(out);
          if (!done) count(value);
        }
        if (op === "1.0/queryPage") (JSON.parse(out).page as unknown[]).forEach(count);
        return out;
      };
    },
  });
  try {
    return { result: await run(), reads };
  } finally {
    Object.defineProperty(convex, "asyncSyscall", original);
  }
}
