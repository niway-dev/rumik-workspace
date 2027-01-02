import { RumikClient, RumikApiError, exitCodeFor, normalizeBaseUrl } from "@rumik/agent-sdk";
import type { Command } from "../ctx";
import {
  formatWorkspaces,
  listWorkspaces,
  rememberWorkspace,
  type Credentials,
  type WorkspaceListEntry,
} from "../config";
import { fmtTime } from "../format";
import { GUIDE } from "../guide";
import { normalizeError, usageError } from "../errors";
import { findLink, type FoundLink } from "../link";
import { doctorVersionCheck } from "../updateCheck";

const KEY_SHAPE = /^rmk_[A-Za-z0-9_-]{43}$/;

const whoami: Command = {
  path: ["whoami"],
  summary: "Show the agent, the member it acts for, its scopes and teams.",
  usage: "whoami [--json]",
  example: "rumik whoami --json",
  destination: "report",
  options: {},
  positionals: [],
  async run(ctx) {
    const who = await ctx.client().whoami();
    rememberWorkspace(ctx.rt, ctx.creds(), {
      id: who.workspace.id,
      slug: who.workspace.slug,
    });
    const mismatch = ctx.resolution?.mismatch ?? null;
    if (mismatch !== null) ctx.note(`warning: ${mismatch.message}`);
    const workspaces = listWorkspaces(ctx.rt);
    const text = [
      `agent:     ${who.agent.name} (${who.agent.id})`,
      `acts for:  ${who.delegator.displayName}`,
      `workspace: ${who.workspace.name} (${who.workspace.slug}), issue prefix ${who.workspace.issuePrefix}`,
      `scopes:    ${who.scopes.join(", ") || "none"}`,
      `personal:  ${who.personalScope ? "can read the member's private drafts" : "no private drafts"}`,
      `expires:   ${who.keyExpiresAt === undefined ? "never" : fmtTime(who.keyExpiresAt)}`,
      `teams:     ${who.teams.map((t) => `${t.key} (${t.name})`).join(", ") || "none"}`,
      `workspaces: ${formatWorkspaces(workspaces)}`,
      ...(mismatch === null ? [] : [`mismatch:  ${mismatch.message}`]),
    ].join("\n");
    ctx.print(
      { ...who, workspaces, ...(mismatch === null ? {} : { mismatch: mismatch.toJSON() }) },
      text,
    );
  },
};

const context: Command = {
  path: ["context"],
  summary: "List the teams with their statuses, labels and projects (cached for 60 s).",
  usage: "context [--team <KEY>] [--refresh] [--json]",
  example: "rumik context --team CORE",
  destination: "report",
  options: {
    team: { type: "string", placeholder: "KEY", description: "Only this team." },
    refresh: { type: "boolean", description: "Skip the local cache." },
  },
  positionals: [],
  async run(ctx) {
    const client = ctx.client();
    const who = await client.context({ refresh: ctx.opts.bool("refresh") });
    rememberWorkspace(ctx.rt, ctx.creds(), {
      id: who.workspace.id,
      slug: who.workspace.slug,
    });
    const mismatch = ctx.resolution?.mismatch ?? null;
    if (mismatch !== null) ctx.note(`warning: ${mismatch.message}`);
    let teams = who.context.teams;
    const only = ctx.opts.str("team");
    if (only !== undefined) {
      const key = await client.resolveTeamKey(only);
      teams = teams.filter((team) => team.teamKey === key);
    }
    const workspaces = listWorkspaces(ctx.rt);
    const value = {
      workspace: who.context.workspace,
      teams,
      workspaces,
      ...(mismatch === null ? {} : { mismatch: mismatch.toJSON() }),
    };
    const lines: string[] = [];
    for (const team of teams) {
      lines.push(`${team.teamKey}`);
      lines.push(
        `  statuses: ${team.statuses.map((s) => `${s.name} (${s.category})`).join(", ") || "none"}`,
      );
      lines.push(`  labels:   ${team.labels.map((l) => l.name).join(", ") || "none"}`);
      lines.push(`  projects: ${team.projects.map((p) => p.name).join(", ") || "none"}`);
    }
    lines.push(
      `workspace labels:   ${who.context.workspace.labels.map((l) => l.name).join(", ") || "none"}`,
    );
    lines.push(
      `workspace projects: ${who.context.workspace.projects.map((p) => p.name).join(", ") || "none"}`,
    );
    lines.push(`workspaces: ${formatWorkspaces(workspaces)}`);
    if (mismatch !== null) lines.push(`mismatch: ${mismatch.message}`);
    ctx.print(value, lines.join("\n"));
  },
};

const guide: Command = {
  path: ["guide"],
  summary: "Print a compact reference: the workflow, the commands and the Markdown rules.",
  usage: "guide",
  example: "rumik guide",
  destination: "local",
  options: {},
  positionals: [],
  async run(ctx) {
    ctx.print({ guide: GUIDE }, GUIDE);
  },
};

type CheckStatus = "ok" | "warn" | "fail" | "skipped";
type Check = { name: string; status: CheckStatus; detail: string };

/** What each scope unlocks, for the doctor's report. */
const SCOPE_UNLOCKS: Record<string, string> = {
  read: "issues list/get/history/diff, comments list, docs list/get, projects list, workflow show, context",
  "drafts:write": "private drafts (issues create without publish, docs create)",
  publish: "issues update, comments add, projects create, docs update/publish, drafts publish",
  lease: "issues start, leases renew/release",
  "workflow:write": "workflow apply (statuses and GitHub rules)",
  "structure:write": "creating labels and teams (never deleting, renaming or inviting)",
  "people:import": "keeping names and emails of imported people (an owner or admin ticks it)",
};

const OPTIONAL_SCOPES = new Set(["workflow:write", "structure:write", "people:import"]);

const doctor: Command = {
  path: ["doctor"],
  summary: "Check the URL, the key, its scopes and the connection; says what is missing.",
  usage: "doctor [--json]",
  example: "rumik doctor",
  destination: "report",
  options: {},
  positionals: [],
  async run(ctx) {
    const version = doctorVersionCheck(ctx.rt);
    const checks: Check[] = [];
    let firstFailure: unknown;
    const fail = (name: string, error: unknown, detail?: string) => {
      firstFailure ??= error;
      checks.push({ name, status: "fail", detail: detail ?? normalizeError(error).message });
    };
    let workspaces: WorkspaceListEntry[] = [];
    try {
      workspaces = listWorkspaces(ctx.rt);
    } catch {
      // See docs/features/cli.md (doctor).
    }

    let link: FoundLink | null = null;
    try {
      link = findLink(ctx.rt);
    } catch (error) {
      fail("link", error);
    }

    let creds: Credentials | undefined;
    try {
      creds = ctx.creds();
      checks.push({
        name: "credentials",
        status: "ok",
        detail: `${creds.profile === null ? "from the environment" : `profile "${creds.profile}"`} (url from ${creds.source.url}, key from ${creds.source.apiKey})`,
      });
    } catch (error) {
      const noDefault =
        workspaces.length > 1 && !workspaces.some((entry) => entry.default)
          ? `${normalizeError(error).message} No default profile is set.`
          : undefined;
      fail("credentials", error, noDefault);
    }

    let urlOk = false;
    if (creds !== undefined) {
      try {
        checks.push({ name: "url", status: "ok", detail: normalizeBaseUrl(creds.url) });
        urlOk = true;
      } catch (error) {
        fail("url", error);
      }
      if (KEY_SHAPE.test(creds.apiKey)) {
        checks.push({
          name: "key",
          status: "ok",
          detail: `${creds.apiKey.slice(0, 12)}... has the right shape`,
        });
      } else {
        fail(
          "key",
          new RumikApiError({ code: "VALIDATION", message: "bad key", status: 0 }),
          "The key must be rmk_ followed by 43 characters. Mint a new one in Settings > Agents.",
        );
      }
    }

    const skip = (name: string, why: string) =>
      checks.push({ name, status: "skipped", detail: why });
    const canCall = creds !== undefined && urlOk && KEY_SHAPE.test(creds.apiKey);
    let scopes: string[] = [];
    if (!canCall) {
      skip("connection", "needs a valid URL and key");
      skip("scopes", "needs a connection");
      skip("context", "needs a connection");
    } else {
      let who: Awaited<ReturnType<RumikClient["whoami"]>> | undefined;
      try {
        who = await ctx.client().whoami();
        rememberWorkspace(ctx.rt, ctx.creds(), {
          id: who.workspace.id,
          slug: who.workspace.slug,
        });
        checks.push({
          name: "connection",
          status: "ok",
          detail: `agent "${who.agent.name}" acting for ${who.delegator.displayName} in ${who.workspace.slug}`,
        });
      } catch (error) {
        const normalized = normalizeError(error);
        fail(
          "connection",
          error,
          normalized.code === "NETWORK"
            ? `Could not reach the server: ${normalized.message}`
            : `The server refused the key (${normalized.code}): ${normalized.message}`,
        );
      }
      if (who === undefined) {
        skip("scopes", "needs a connection");
        skip("context", "needs a connection");
      } else {
        scopes = who.scopes;
        const missing = Object.keys(SCOPE_UNLOCKS).filter(
          (s) => !scopes.includes(s) && !OPTIONAL_SCOPES.has(s),
        );
        checks.push({
          name: "scopes",
          status: missing.length === 0 ? "ok" : "warn",
          detail:
            missing.length === 0
              ? `has ${scopes.join(", ") || "none"}`
              : `has ${scopes.join(", ") || "none"}; missing ${missing.map((s) => `${s} (${SCOPE_UNLOCKS[s]})`).join("; ")}`,
        });
        if (who.keyExpiresAt !== undefined) {
          const days = (who.keyExpiresAt - ctx.rt.now()) / 86_400_000;
          checks.push({
            name: "expiry",
            status: days < 7 ? "warn" : "ok",
            detail: `expires ${fmtTime(who.keyExpiresAt)} (${Math.max(0, Math.floor(days))} days)`,
          });
        }
        if (!scopes.includes("read")) {
          skip("context", "needs the read scope");
        } else {
          try {
            const full = await ctx.client().context({ refresh: true });
            checks.push({
              name: "context",
              status: full.context.teams.length === 0 ? "warn" : "ok",
              detail:
                full.context.teams.length === 0
                  ? "the key covers no team; ask for one in Settings > Agents"
                  : `${full.context.teams.length} team(s): ${full.context.teams.map((t) => t.teamKey).join(", ")}`,
            });
          } catch (error) {
            fail("context", error);
          }
        }
        if (link !== null) {
          try {
            const { team } = link.link;
            const mismatch = ctx.resolution?.mismatch ?? null;
            if (mismatch !== null) throw mismatch;
            if (who.workspace.id !== link.link.workspaceId) {
              throw new RumikApiError({
                code: "FORBIDDEN",
                status: 0,
                reason: "link_workspace",
                message: `${link.path} links this repository to workspace "${link.link.workspace}", but the key belongs to workspace "${who.workspace.slug}".`,
              });
            }
            if (!who.teams.some((row) => row.key.toUpperCase() === team.toUpperCase())) {
              throw usageError(
                `${link.path} links team ${team}, which this key does not cover (${who.teams.map((row) => row.key).join(", ") || "none"}). Add it in Settings > Agents, or run \`rumik link --team <KEY>\`.`,
              );
            }
            checks.push({ name: "link", status: "ok", detail: `team ${team} (${link.path})` });
          } catch (error) {
            fail("link", error);
          }
        }
      }
    }

    checks.push({ name: "version", ...(await version) });
    const ok = firstFailure === undefined;
    const mismatch = ctx.resolution?.mismatch ?? null;
    ctx.print(
      { ok, checks, workspaces, ...(mismatch === null ? {} : { mismatch: mismatch.toJSON() }) },
      [
        ...checks.map(
          (c) => `${c.status.toUpperCase().padEnd(7)} ${c.name.padEnd(11)} ${c.detail}`,
        ),
        `workspaces: ${formatWorkspaces(workspaces)}`,
        ...(mismatch === null ? [] : [`mismatch: ${mismatch.message}`]),
        ok ? "All checks passed." : "Fix the failed checks above, then run `rumik doctor` again.",
      ].join("\n"),
    );
    return ok ? 0 : exitCodeFor(firstFailure);
  },
};

export const orientationCommands: Command[] = [whoami, context, guide, doctor];
