import { parseIssueKeyArg, type DocView } from "@rumik/agent-sdk";
import type { Command, Ctx } from "../ctx";
import { usageError } from "../errors";
import { readMarkdownFile } from "../files";
import { table, truncate } from "../format";
import { resolveTeam } from "../link";
import { requireTeam } from "../suggest";

const docKeyArg = (ctx: Ctx) => ctx.client().docKey(ctx.args[0] ?? "");

function docRow(doc: DocView): string[] {
  return [
    doc.key,
    doc.status,
    truncate(doc.title, 70),
    doc.tags.length === 0 ? "" : `[${doc.tags.join(", ")}]`,
    doc.editMode === "publish" ? "publish mode" : "",
  ];
}

const list: Command = {
  path: ["docs", "list"],
  summary: "List the documents the key can read, in number order.",
  usage: "docs list [--team <KEY>] [--limit N] [--cursor c | --all] [--json]",
  example: "rumik docs list --team CORE",
  options: {
    team: { type: "string", placeholder: "KEY", description: "Only this team's documents." },
    limit: { type: "string", placeholder: "N", description: "Page size, 1 to 100 (default 50)." },
    cursor: {
      type: "string",
      placeholder: "cursor",
      description: "The nextCursor of the previous page.",
    },
    all: { type: "boolean", description: "Follow every page." },
  },
  positionals: [],
  async run(ctx) {
    if (ctx.opts.bool("all") && ctx.opts.has("cursor")) {
      throw usageError("Use --all or --cursor, not both.", { field: "cursor" });
    }
    const team = ctx.opts.str("team");
    const limit = ctx.opts.int("limit", { min: 1, max: 100 });
    const docs: DocView[] = [];
    let cursor = ctx.opts.str("cursor");
    let next: string | null = null;
    do {
      const page = await ctx.client().docs.list({
        ...(team === undefined ? {} : { teamKey: team }),
        ...(limit === undefined ? {} : { limit }),
        ...(cursor === undefined ? {} : { cursor }),
      });
      docs.push(...page.docs);
      next = page.nextCursor;
      cursor = next ?? undefined;
    } while (ctx.opts.bool("all") && next !== null);
    const lines = [docs.length === 0 ? "No documents." : table(docs.map(docRow))];
    if (next !== null) lines.push(`More: rerun with --cursor ${next} (or --all).`);
    ctx.print({ docs, nextCursor: next }, lines.join("\n"));
  },
};

const get: Command = {
  path: ["docs", "get"],
  summary: "Show a document: metadata, then its body as Markdown.",
  usage: "docs get <DOC-KEY> [--md | --json]",
  example: "rumik docs get DOC-3 --md > spec.md",
  options: { md: { type: "boolean", description: "Print only the body Markdown, no metadata." } },
  positionals: ["DOC-KEY"],
  async run(ctx) {
    if (ctx.json && ctx.opts.bool("md"))
      throw usageError("Use --md or --json, not both.", { field: "md" });
    const detail = await ctx.client().docs.get(docKeyArg(ctx));
    if (ctx.opts.bool("md")) {
      ctx.print({ markdown: detail.markdown }, detail.markdown);
      return;
    }
    const { doc } = detail;
    const header = [
      `${doc.key}  ${doc.title}`,
      `status: ${doc.status} | scope: ${doc.scopeKey}${doc.teamKey === undefined ? "" : ` (${doc.teamKey})`} | rev ${doc.rev} | body rev ${detail.bodyRev}`,
      `tags: ${doc.tags.join(", ") || "none"} | access: ${doc.access}${doc.live ? " | live editing session open" : ""}${doc.editMode === "publish" ? " | publish mode" : ""}`,
    ].join("\n");
    ctx.print(
      { doc, bodyRev: detail.bodyRev, links: detail.links, markdown: detail.markdown },
      `${header}\n\n${detail.markdown === "" ? "(empty)" : detail.markdown.trimEnd()}`,
    );
  },
};

const create: Command = {
  path: ["docs", "create"],
  summary:
    "Create a document (a private draft when the key lacks publish); optionally make it an issue's spec. Documents belong to a team, not to a project: there is no --project.",
  usage:
    "docs create [--team <KEY>] --title <t> [--file f.md] [--tags a,b] [--spec-for CORE-11] [--json]",
  example:
    'rumik docs create --team CORE --title "Login design" --file design.md --spec-for CORE-11',
  options: {
    team: {
      type: "string",
      placeholder: "KEY",
      description: "Team key (default: the linked team).",
    },
    title: {
      type: "string",
      placeholder: "text",
      description: "Title (default: the file's frontmatter title).",
    },
    file: {
      type: "string",
      placeholder: "file",
      description: "Body from a .md file (- is stdin); frontmatter is stripped.",
    },
    tags: { type: "string", placeholder: "a,b", description: "Comma-separated tags." },
    "spec-for": {
      type: "string",
      placeholder: "CORE-11",
      description: "Link the new document as this issue's spec.",
    },
  },
  positionals: [],
  async run(ctx) {
    const { team } = await resolveTeam(ctx, 'rumik docs create --team CORE --title "Login design"');
    const file = ctx.opts.str("file");
    const parsed = file === undefined ? undefined : await readMarkdownFile(ctx, file, "file");
    const title = (ctx.opts.str("title") ?? parsed?.title)?.trim();
    if (title === undefined || title === "") {
      throw usageError(
        'Missing --title (the file has no frontmatter title either). Example: rumik docs create --team CORE --title "Login design"',
        {
          field: "title",
        },
      );
    }
    const specFor = ctx.opts.str("spec-for");
    const issueKey = specFor === undefined ? undefined : parseIssueKeyArg(specFor, "spec-for");
    const tags = ctx.opts.csv("tags");
    const client = ctx.client();
    const workspace = await ctx.workspace();
    const result = await client.docs.create({
      title,
      teamKey: team,
      ...(tags === undefined ? {} : { tags }),
      ...(parsed === undefined ? {} : { content: parsed.content }),
    });

    let specLinked = false;
    if (issueKey !== undefined) {
      if (result.draft) {
        ctx.note(
          `${result.key} is a private draft (the key lacks the publish scope), so it was not linked to ${issueKey}. Publish it with \`rumik docs publish ${result.key} --team ${team}\`, then \`rumik issues update ${issueKey} --spec ${result.key}\`.`,
        );
      } else {
        try {
          await client.issues.update(issueKey, { patch: { specDocKey: result.key } });
          specLinked = true;
        } catch (error) {
          ctx.note(
            `${result.key} was created, but linking it to ${issueKey} failed. Retry with \`rumik issues update ${issueKey} --spec ${result.key}\`.`,
          );
          throw error;
        }
      }
    }
    ctx.print(
      {
        key: result.key,
        docId: result.docId,
        number: result.number,
        draft: result.draft,
        ...(result.bodyRev === undefined ? {} : { bodyRev: result.bodyRev }),
        ...(issueKey === undefined ? {} : { specFor: issueKey, specLinked }),
        operationId: result.operationId,
        workspace: { id: workspace.id, slug: workspace.slug },
      },
      result.draft
        ? `Created ${result.key} as a private draft in ${workspace.slug}. Publish it with: rumik docs publish ${result.key} --team ${team}`
        : `Created ${result.key}${specLinked ? `, linked as the spec of ${issueKey}` : ""} in ${workspace.slug}.`,
    );
  },
};

const update: Command = {
  path: ["docs", "update"],
  summary:
    "Change a document's title, tags or body (the body is merged if people are editing it live).",
  usage: "docs update <DOC-KEY> [--title t] [--tags a,b] [--file f.md] [--base-rev N] [--json]",
  example: "rumik docs update DOC-3 --file design.md",
  options: {
    title: { type: "string", placeholder: "text", description: "New title." },
    tags: { type: "string", placeholder: "a,b", description: "Replace the tags." },
    file: {
      type: "string",
      placeholder: "file",
      description: "New body from a .md file (- is stdin); frontmatter is stripped.",
    },
    "base-rev": {
      type: "string",
      placeholder: "N",
      description:
        "The body revision you edited from (default: the current one; a stale one answers conflict).",
    },
  },
  positionals: ["DOC-KEY"],
  async run(ctx) {
    const client = ctx.client();
    const key = docKeyArg(ctx);
    const title = ctx.opts.str("title");
    const tags = ctx.opts.csv("tags");
    const file = ctx.opts.str("file");
    if (title === undefined && tags === undefined && file === undefined) {
      throw usageError("Nothing to update. Pass --title, --tags or --file.");
    }
    const parsed = file === undefined ? undefined : await readMarkdownFile(ctx, file, "file");
    const patch = {
      ...(title === undefined ? {} : { title }),
      ...(tags === undefined ? {} : { tags }),
    };
    let body:
      | {
          content: NonNullable<typeof parsed>["content"];
          baseBodyRev: number;
          baseMarkdown?: string;
        }
      | undefined;
    if (parsed !== undefined) {
      const current = await client.docs.get(key);
      const explicit = ctx.opts.int("base-rev", { min: 0 });
      const baseBodyRev = explicit ?? current.bodyRev;
      if (explicit === undefined) {
        ctx.note(
          `No --base-rev: ${key} is written against its current body revision ${current.bodyRev}.`,
        );
      }
      body = {
        content: parsed.content,
        baseBodyRev,
        // The base text lets the server merge into a live editing session; only the current text is known.
        ...(baseBodyRev === current.bodyRev ? { baseMarkdown: current.markdown } : {}),
      };
    }
    const workspace = await ctx.workspace();
    const result = await client.docs.update(key, {
      ...(Object.keys(patch).length === 0 ? {} : { patch }),
      ...(body === undefined ? {} : { body }),
    });
    ctx.print(
      {
        key,
        rev: result.rev,
        ...(result.bodyRev === undefined ? {} : { bodyRev: result.bodyRev }),
        ...(result.merged === undefined ? {} : { merged: result.merged }),
        operationId: result.operationId,
        workspace: { id: workspace.id, slug: workspace.slug },
      },
      `Updated ${key} (rev ${result.rev}${result.bodyRev === undefined ? "" : `, body rev ${result.bodyRev}`})${result.merged === true ? "; merged into the live editing session" : ""} in ${workspace.slug}.`,
    );
  },
};

const publish: Command = {
  path: ["docs", "publish"],
  summary: "Move your private draft document into a team's scope (needs the publish scope).",
  usage: "docs publish <DOC-KEY> --team <KEY> [--json]",
  example: "rumik docs publish DOC-3 --team CORE",
  options: {
    team: { type: "string", placeholder: "KEY", description: "Target team key (required)." },
  },
  positionals: ["DOC-KEY"],
  async run(ctx) {
    const key = docKeyArg(ctx);
    const team = await requireTeam(ctx, `rumik docs publish ${key} --team CORE`);
    const workspace = await ctx.workspace();
    const result = await ctx.client().docs.publish(key, { teamKey: team });
    ctx.print(
      {
        key,
        rev: result.rev,
        operationId: result.operationId,
        workspace: { id: workspace.id, slug: workspace.slug },
      },
      `Published ${key} to ${team.toUpperCase()} (rev ${result.rev}) in ${workspace.slug}.`,
    );
  },
};

export const docCommands: Command[] = [list, get, create, update, publish];
