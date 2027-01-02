// The ten tools. Each is one task an agent does, not one HTTP route: `rumik_issue_get` reads the
// issue, its description and its comments in one call; `rumik_doc_write` creates, updates or
// publishes. All input and output is Markdown and readable keys; the SDK converts, retries
// idempotently and resolves names, and a failure comes back as text that says how to fix it.
import {
  RumikApiError,
  localError,
  resolveBodyInput,
  type RumikClient,
  type StatusCategory,
} from "@rumik/agent-sdk";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  activityMarkdown,
  contextMarkdown,
  docMarkdown,
  errorMarkdown,
  issueListMarkdown,
  issueMarkdown,
  leaseMarkdown,
  namesOf,
} from "./render";

export type ToolResult = { text: string; isError?: boolean };

export type ToolSpec<Shape extends z.ZodRawShape = z.ZodRawShape> = {
  name: string;
  title: string;
  description: string;
  input: Shape;
  /** `true` for a tool that only reads. */
  readOnly: boolean;
  run(client: RumikClient, args: z.infer<z.ZodObject<Shape>>): Promise<string>;
};

const PRIORITIES = ["none", "urgent", "high", "medium", "low"] as const;
const CATEGORIES = ["backlog", "unstarted", "started", "review", "completed", "canceled"] as const;

const key = (what: string, example: string) =>
  z.string().describe(`The ${what} key, such as ${example}.`);

function priorityOf(name: (typeof PRIORITIES)[number] | undefined): number | undefined {
  return name === undefined ? undefined : PRIORITIES.indexOf(name);
}

/** Defines a tool and keeps its argument types tied to its schema. */
function tool<Shape extends z.ZodRawShape>(spec: ToolSpec<Shape>): ToolSpec {
  return spec as unknown as ToolSpec;
}

const need = (condition: unknown, message: string, field: string): void => {
  if (!condition) throw localError(message, { field, reason: "missing" });
};

const rumik_context = tool({
  name: "rumik_context",
  title: "Rumik context",
  description:
    "Who you are in Rumik and what you can name: your scopes, the teams, and each team's statuses, labels and projects. Call it first when you need a team key or a valid status name.",
  readOnly: true,
  input: { refresh: z.boolean().optional().describe("Read it again instead of the short cache.") },
  async run(client, args) {
    return contextMarkdown(await client.context({ refresh: args.refresh === true }));
  },
});

const rumik_issues_list = tool({
  name: "rumik_issues_list",
  title: "List issues",
  description:
    "Lists the issues of one team in sort-key order, optionally filtered by status category or text.",
  readOnly: true,
  input: {
    teamKey: key("team", "CORE"),
    statusCategory: z.enum(CATEGORIES).optional().describe("Only issues in this status category."),
    text: z.string().optional().describe("Match a title substring or an exact issue key."),
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z.string().optional().describe("The cursor a previous page ended with."),
  },
  async run(client, args) {
    const page = await client.issues.list({
      teamKey: args.teamKey,
      ...(args.statusCategory === undefined
        ? {}
        : { statusCategory: args.statusCategory as StatusCategory }),
      ...(args.text === undefined ? {} : { text: args.text }),
      ...(args.limit === undefined ? {} : { limit: args.limit }),
      ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
    });
    const { context } = await client.context();
    return issueListMarkdown(page.issues, page.nextCursor, namesOf(context));
  },
});

const rumik_issue_get = tool({
  name: "rumik_issue_get",
  title: "Read an issue",
  description:
    "Reads one issue: its facts, lease, branch name, linked documents, description (Markdown) and comments. Read the spec document first; the other linked documents are attachments. It prints the description revision that a description change needs.",
  readOnly: true,
  input: { key: key("issue", "CORE-11") },
  async run(client, args) {
    const [detail, comments, who] = await Promise.all([
      client.issues.get(args.key),
      client.comments.list(args.key),
      client.context(),
    ]);
    return issueMarkdown(detail, comments.comments, namesOf(who.context));
  },
});

const rumik_issue_write = tool({
  name: "rumik_issue_write",
  title: "Create or update an issue",
  description:
    "Creates an issue (pass teamKey and title) or updates one (pass key). Names (status, labels, project) are checked against the team, and the description is Markdown. To change the description of an existing issue pass descriptionBaseRev, the revision rumik_issue_get printed. A key without the publish scope parks a new issue as a private draft for a member to publish. Link a spec with specDocKey (DOC-3), the document to read first, and other documents, which are attachments, with docKeys.",
  readOnly: false,
  input: {
    key: key("issue", "CORE-11").optional().describe("The issue to update; leave out to create."),
    teamKey: key("team", "CORE").optional().describe("The team of a new issue."),
    title: z.string().optional(),
    status: z.string().optional().describe("A status name of the team, such as In Progress."),
    priority: z.enum(PRIORITIES).optional(),
    labels: z.array(z.string()).optional().describe("Label names; on update this replaces them."),
    project: z.string().nullable().optional().describe("A project name; null clears it."),
    specDocKey: key("document", "DOC-3")
      .nullable()
      .optional()
      .describe("The spec document, the one to read first; null unlinks it."),
    docKeys: z
      .array(key("document", "DOC-4"))
      .optional()
      .describe(
        "The other linked documents (attachments, not the spec); on update this replaces them and [] unlinks all.",
      ),
    description: z.string().optional().describe("The description as Markdown."),
    descriptionBaseRev: z
      .number()
      .int()
      .optional()
      .describe("The description revision you read; required to change a description."),
  },
  async run(client, args) {
    if (args.key === undefined) {
      need(args.teamKey, "Creating an issue needs teamKey.", "teamKey");
      need(args.title, "Creating an issue needs title.", "title");
      const created = await client.issues.create({
        teamKey: args.teamKey!,
        title: args.title!,
        ...(args.status === undefined ? {} : { status: args.status }),
        ...(args.priority === undefined ? {} : { priority: priorityOf(args.priority)! }),
        ...(args.labels === undefined ? {} : { labels: args.labels }),
        ...(typeof args.project === "string" ? { project: args.project } : {}),
        ...(typeof args.specDocKey === "string" ? { specDocKey: args.specDocKey } : {}),
        ...(args.docKeys === undefined ? {} : { docKeys: args.docKeys }),
        ...(args.description === undefined ? {} : { description: args.description }),
      });
      return created.draft
        ? `Saved as a private draft (changeset \`${created.changesetId}\`): this key cannot publish, so a member has to publish it.`
        : `Created **${created.key}**.`;
    }
    const patch = {
      ...(args.title === undefined ? {} : { title: args.title }),
      ...(args.status === undefined ? {} : { status: args.status }),
      ...(args.priority === undefined ? {} : { priority: priorityOf(args.priority)! }),
      ...(args.labels === undefined ? {} : { labels: args.labels }),
      ...(args.project === undefined ? {} : { project: args.project }),
      ...(args.specDocKey === undefined ? {} : { specDocKey: args.specDocKey }),
      ...(args.docKeys === undefined ? {} : { docKeys: args.docKeys }),
    };
    if (args.description !== undefined) {
      need(
        args.descriptionBaseRev !== undefined,
        "Changing the description needs descriptionBaseRev: read the issue with rumik_issue_get and pass the description revision it prints.",
        "descriptionBaseRev",
      );
    }
    const result = await client.issues.update(args.key, {
      ...(Object.keys(patch).length === 0 ? {} : { patch }),
      ...(args.description === undefined
        ? {}
        : { description: { markdown: args.description, baseRev: args.descriptionBaseRev! } }),
    });
    return `Updated **${args.key.toUpperCase()}** (revision ${result.rev}${
      result.bodyRev === undefined ? "" : `, description revision ${result.bodyRev}`
    }).`;
  },
});

const rumik_issue_start = tool({
  name: "rumik_issue_start",
  title: "Start an issue",
  description:
    "Claims the issue's lease and moves it to started. Returns the lease token: keep it, rumik_lease needs it to renew or release. Another agent holding the lease makes this fail.",
  readOnly: false,
  input: {
    key: key("issue", "CORE-11"),
    ttlMinutes: z.number().int().min(1).optional().describe("How long the lease lasts."),
    runUrl: z.string().optional().describe("A link to this run, shown to the team."),
  },
  async run(client, args) {
    const started = await client.issues.start(args.key, {
      ...(args.ttlMinutes === undefined ? {} : { ttlMinutes: args.ttlMinutes }),
      ...(args.runUrl === undefined ? {} : { runUrl: args.runUrl }),
    });
    return [
      `Started **${started.issue.key}**: ${started.issue.title}`,
      `- Branch: \`${started.branchName}\``,
      leaseMarkdown(started.lease),
      `- Lease token: \`${started.leaseToken}\` (keep it; rumik_lease needs it)`,
    ].join("\n");
  },
});

const rumik_issue_activity = tool({
  name: "rumik_issue_activity",
  title: "Issue activity",
  description:
    "The history of an issue, newest first, optionally only after a revision you already know.",
  readOnly: true,
  input: {
    key: key("issue", "CORE-11"),
    sinceRev: z.number().int().optional().describe("Only operations after this revision."),
    limit: z.number().int().min(1).max(200).optional(),
  },
  async run(client, args) {
    const result = await client.issues.activity(args.key, {
      ...(args.sinceRev === undefined ? {} : { sinceRev: args.sinceRev }),
      ...(args.limit === undefined ? {} : { limit: args.limit }),
    });
    return activityMarkdown(args.key.toUpperCase(), result.activity, result.truncated);
  },
});

const rumik_comment_add = tool({
  name: "rumik_comment_add",
  title: "Comment on an issue",
  description: "Adds a comment (Markdown) to an issue, optionally as a reply.",
  readOnly: false,
  input: {
    key: key("issue", "CORE-11"),
    body: z.string().min(1),
    parentCommentId: z.string().optional().describe("The id of the comment to reply to."),
  },
  async run(client, args) {
    const created = await client.comments.create(args.key, {
      body: args.body,
      ...(args.parentCommentId === undefined ? {} : { parentCommentId: args.parentCommentId }),
    });
    return `Commented on **${args.key.toUpperCase()}** (comment \`${created.commentId}\`).`;
  },
});

const rumik_doc_get = tool({
  name: "rumik_doc_get",
  title: "Read a document",
  description:
    "Reads one document as Markdown with its facts and the body revision a body change needs.",
  readOnly: true,
  input: { key: key("document", "DOC-3") },
  async run(client, args) {
    return docMarkdown(await client.docs.get(args.key));
  },
});

const DOC_STATUSES = ["draft", "in_review", "published", "deprecated"] as const;

const rumik_doc_write = tool({
  name: "rumik_doc_write",
  title: "Create, update or publish a document",
  description:
    "action=create makes a document (title, teamKey, markdown). action=update changes one (key; markdown plus baseBodyRev, the revision rumik_doc_get printed; and/or title, tags, status). Pass baseMarkdown, what you read, so a merge has a base. If the body moved since, onConflict=propose parks your change as a proposal that a member reviews in the Offline 3-way merge screen instead of failing; propose=true parks it without trying to write. A document in publish mode never takes your body edit directly: it is saved as a proposal for a person to publish. action=publish moves a private document to a team (key, teamKey).",
  readOnly: false,
  input: {
    action: z.enum(["create", "update", "publish"]),
    key: key("document", "DOC-3").optional().describe("The document to update or publish."),
    title: z.string().optional(),
    teamKey: key("team", "CORE").optional().describe("The team to create in, or publish to."),
    markdown: z.string().optional().describe("The new body as Markdown."),
    baseBodyRev: z.number().int().optional().describe("The body revision you read."),
    baseMarkdown: z.string().optional().describe("The body Markdown you read, for the merge."),
    tags: z.array(z.string()).optional(),
    status: z.enum(DOC_STATUSES).optional(),
    onConflict: z.enum(["error", "propose"]).optional().describe("What a stale body does."),
    propose: z.boolean().optional().describe("Park the change as a proposal; write nothing."),
  },
  async run(client, args) {
    if (args.action === "create") {
      need(args.title, "Creating a document needs title.", "title");
      const created = await client.docs.create({
        title: args.title!,
        ...(args.teamKey === undefined ? {} : { teamKey: args.teamKey }),
        ...(args.tags === undefined ? {} : { tags: args.tags }),
        ...(args.status === undefined ? {} : { status: args.status }),
        ...(args.markdown === undefined ? {} : { markdown: args.markdown }),
      });
      return created.draft
        ? `Created **${created.key}** as a private draft: this key cannot publish. Publish it with action=publish and a teamKey, or ask a member.`
        : `Created **${created.key}**.`;
    }
    need(args.key, `action=${args.action} needs key.`, "key");
    const docKey = args.key!;
    if (args.action === "publish") {
      need(args.teamKey, "Publishing needs teamKey.", "teamKey");
      const published = await client.docs.publish(docKey, { teamKey: args.teamKey! });
      return `Published **${docKey.toUpperCase()}** to ${args.teamKey!.toUpperCase()} (revision ${published.rev}).`;
    }
    const patch = {
      ...(args.title === undefined ? {} : { title: args.title }),
      ...(args.tags === undefined ? {} : { tags: args.tags }),
      ...(args.status === undefined ? {} : { status: args.status }),
    };
    const hasPatch = Object.keys(patch).length > 0;
    if (args.markdown !== undefined) {
      need(
        args.baseBodyRev !== undefined,
        "Changing the body needs baseBodyRev: read the document with rumik_doc_get and pass the body revision it prints.",
        "baseBodyRev",
      );
    }
    need(
      args.markdown !== undefined || hasPatch,
      "Send markdown, a title, tags or a status to change.",
      "markdown",
    );
    if (args.propose === true) {
      need(args.markdown, "propose=true needs markdown.", "markdown");
      return await propose(client, docKey, args);
    }
    try {
      const updated = await client.docs.update(docKey, {
        ...(hasPatch ? { patch } : {}),
        ...(args.markdown === undefined
          ? {}
          : {
              body: {
                markdown: args.markdown,
                baseBodyRev: args.baseBodyRev!,
                ...(args.baseMarkdown === undefined ? {} : { baseMarkdown: args.baseMarkdown }),
              },
            }),
      });
      return `Updated **${docKey.toUpperCase()}** (revision ${updated.rev}${
        updated.bodyRev === undefined ? "" : `, body revision ${updated.bodyRev}`
      })${updated.merged === true ? ", merged into the live editing session" : ""}.`;
    } catch (error) {
      if (
        error instanceof RumikApiError &&
        args.markdown !== undefined &&
        (error.isPublishMode || (error.code === "CONFLICT" && args.onConflict === "propose"))
      ) {
        return await propose(client, docKey, args, error);
      }
      throw error;
    }
  },
});

async function propose(
  client: RumikClient,
  docKey: string,
  args: {
    markdown?: string | undefined;
    baseBodyRev?: number | undefined;
    baseMarkdown?: string | undefined;
    title?: string | undefined;
    tags?: string[] | undefined;
    status?: string | undefined;
  },
  cause?: RumikApiError,
): Promise<string> {
  const doc = await client.docs.get(docKey);
  const content = resolveBodyInput({ markdown: args.markdown }, "markdown");
  const baseContent =
    args.baseMarkdown === undefined
      ? undefined
      : resolveBodyInput({ markdown: args.baseMarkdown }, "baseMarkdown");
  const patch = {
    ...(args.title === undefined ? {} : { title: args.title }),
    ...(args.tags === undefined ? {} : { tags: args.tags }),
    ...(args.status === undefined ? {} : { status: args.status }),
  };
  const baseBodyRev = args.baseBodyRev ?? doc.bodyRev;
  // The body the author started from: what they sent, else the current one when they read it now.
  const base =
    baseContent ?? (baseBodyRev === doc.bodyRev ? (doc.content ?? undefined) : undefined);
  const seed = [doc.doc.id, String(baseBodyRev), JSON.stringify(content), JSON.stringify(patch)];
  const sent = await client.drafts.proposeDocUpdate({
    // Derived, so a host that retries the call lands in the same changeset.
    changesetId: deriveId("rumik-mcp-propose", ...seed),
    operationId: deriveId("rumik-mcp-propose-op", ...seed),
    name: `mcp: ${doc.doc.key} ${doc.doc.title}`.slice(0, 120),
    doc: { id: doc.doc.id, scopeKey: doc.doc.scopeKey },
    baseBodyRev,
    content,
    ...(base === undefined ? {} : { baseContent: base }),
    ...(Object.keys(patch).length === 0 ? {} : { patch }),
  });
  const parked = `Parked your change to **${docKey.toUpperCase()}** as a proposal`;
  return [
    cause?.isPublishMode === true
      ? "This document needs a person to publish changes, so your edit was saved as a proposal."
      : `${parked}${cause === undefined ? "" : ` (the body moved: ${cause.message})`}.`,
    `- Changeset: \`${sent.changesetId}\``,
    `A member reviews it in the Offline 3-way merge screen and publishes the merged text; nothing was written to the document.`,
  ].join("\n");
}

const rumik_lease = tool({
  name: "rumik_lease",
  title: "Renew or release a lease",
  description:
    "Renews the lease you took with rumik_issue_start, or releases it when you are done. Needs the lease token that call returned.",
  readOnly: false,
  input: {
    action: z.enum(["renew", "release"]),
    key: key("issue", "CORE-11"),
    leaseToken: z.string().describe("The token rumik_issue_start returned."),
    ttlMinutes: z.number().int().min(1).optional().describe("A renewal's new length."),
    runUrl: z.string().optional(),
  },
  async run(client, args) {
    const result =
      args.action === "renew"
        ? await client.leases.renew(args.key, {
            leaseToken: args.leaseToken,
            ...(args.ttlMinutes === undefined ? {} : { ttlMinutes: args.ttlMinutes }),
            ...(args.runUrl === undefined ? {} : { runUrl: args.runUrl }),
          })
        : await client.leases.release(args.key, { leaseToken: args.leaseToken });
    return `${args.action === "renew" ? "Renewed" : "Released"} the lease on **${args.key.toUpperCase()}**.\n${leaseMarkdown(result.lease)}`;
  },
});

export const TOOLS: readonly ToolSpec[] = [
  rumik_context,
  rumik_issues_list,
  rumik_issue_get,
  rumik_issue_write,
  rumik_issue_start,
  rumik_issue_activity,
  rumik_comment_add,
  rumik_doc_get,
  rumik_doc_write,
  rumik_lease,
];

/** Runs a tool; a failure becomes a result that tells the model how to correct the call. */
export async function runTool(
  client: RumikClient,
  spec: ToolSpec,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  try {
    return { text: await spec.run(client, args as never) };
  } catch (error) {
    if (error instanceof RumikApiError) return { text: errorMarkdown(error), isError: true };
    return {
      text: `**INTERNAL**: ${error instanceof Error ? error.message : "The tool failed."}`,
      isError: true,
    };
  }
}

/** A UUIDv7-shaped id derived from `parts`: the same proposal always gets the same id. */
function deriveId(...parts: string[]): string {
  const bytes = Buffer.from(
    createHash("sha256").update(parts.join("\u0000")).digest().subarray(0, 16),
  );
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
