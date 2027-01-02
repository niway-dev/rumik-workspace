import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const GUIDE_TOPICS = [
  "import",
  "issues",
  "docs",
  "markdown",
  "workflow",
  "permissions",
  "errors",
] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

export function isGuideTopic(value: string): value is GuideTopic {
  return (GUIDE_TOPICS as readonly string[]).includes(value);
}

// See docs/features/cli.md (The guide topics).
export function readGuide(topic: GuideTopic): string {
  const file = new URL(`../guides/${topic}.md`, import.meta.url);
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(
      `The packaged guide is missing (${fileURLToPath(file)}): ${(error as Error).message}`,
      { cause: error },
    );
  }
}
