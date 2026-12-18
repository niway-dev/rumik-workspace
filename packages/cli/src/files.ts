import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseMarkdown, type ProseMirrorDoc } from "@rumik/agent-sdk";
import type { Ctx } from "./ctx";
import { usageError } from "./errors";

/** A text file, or standard input for `-`; a missing file is a usage error naming the path. */
export async function readTextFile(ctx: Ctx, path: string, flag: string): Promise<string> {
  if (path === "-") return await ctx.rt.readStdin();
  const full = resolve(ctx.rt.cwd, path);
  try {
    return readFileSync(full, "utf8");
  } catch (error) {
    const reason = (error as { code?: string }).code ?? "unreadable";
    throw usageError(`--${flag}: cannot read ${path} (${reason}).`, { field: flag });
  }
}

/**
 * The body text from `--body` or `--body-file` (`-` is stdin). Giving both is an error; giving
 * neither returns `undefined`.
 */
export async function readBodyOption(
  ctx: Ctx,
  names: { text: string; file: string } = { text: "body", file: "body-file" },
): Promise<string | undefined> {
  const text = ctx.opts.str(names.text);
  const file = ctx.opts.str(names.file);
  if (text !== undefined && file !== undefined) {
    throw usageError(`Use --${names.text} or --${names.file}, not both.`, { field: names.text });
  }
  if (file !== undefined) return await readTextFile(ctx, file, names.file);
  return text;
}

export type MarkdownFile = {
  content: ProseMirrorDoc;
  /** The `title:` of the file's YAML frontmatter, when it has one. */
  title: string | undefined;
};

/**
 * A `.md` file for a document write: parsed and checked locally (an unsupported construct names its
 * line), with the YAML frontmatter stripped and only its `title` read, the rule the desktop mirror uses.
 */
export async function readMarkdownFile(
  ctx: Ctx,
  path: string,
  flag: string,
): Promise<MarkdownFile> {
  const text = await readTextFile(ctx, path, flag);
  const parsed = parseMarkdown(text, "body");
  return { content: parsed.content, title: frontmatterTitle(parsed.frontmatter) };
}

function frontmatterTitle(frontmatter: string | null): string | undefined {
  if (frontmatter === null) return undefined;
  const match = /^title:[ \t]*(.+?)[ \t]*$/m.exec(frontmatter);
  if (match?.[1] === undefined) return undefined;
  const value = match[1];
  const quoted = /^(["'])(.*)\1$/.exec(value);
  return quoted?.[2] ?? value;
}
