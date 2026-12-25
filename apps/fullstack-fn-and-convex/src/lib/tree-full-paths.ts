import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Every full path of the generated route tree, as TanStack prints them. For tests. */
export function treeFullPaths(): string[] {
  const source = readFileSync(resolve(process.cwd(), "src/routeTree.gen.ts"), "utf8");
  const block = /fullPaths:\s*([\s\S]*?)\n\s*fileRoutesByTo:/.exec(source);
  if (block === null) throw new Error("routeTree.gen.ts has no fullPaths union");
  return [...block[1]!.matchAll(/'([^']+)'/g)].map((match) => match[1]!);
}
