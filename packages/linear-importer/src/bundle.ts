import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LinearComment, LinearData, LinearIssue } from "./linear";

/**
 * The bundle is what `prepare` writes and `upload` reads: a folder a person can open and check
 * before anything reaches Rumik.
 *
 *   manifest.json            when and what was fetched
 *   linear.json              teams, states, labels, projects, issues and comments (no long text)
 *   issues/<identifier>.md   each issue's description, as Linear returned it
 *   comments/<id>.md         each comment's body
 *
 * It holds private data from Linear: it is git-ignored and must never be committed.
 */

export const BUNDLE_VERSION = 1;

export type Manifest = {
  version: typeof BUNDLE_VERSION;
  fetchedAt: string;
  teamKeys: string[];
  includeClosed: boolean;
  counts: {
    teams: number;
    states: number;
    labels: number;
    projects: number;
    issues: number;
    comments: number;
  };
};

export type Bundle = { manifest: Manifest; data: LinearData };

type StoredComment = Omit<LinearComment, "body"> & { bodyFile: string };
type StoredIssue = Omit<LinearIssue, "description" | "comments"> & {
  descriptionFile: string | null;
  comments: StoredComment[];
};
type StoredData = Omit<LinearData, "issues"> & { issues: StoredIssue[] };

/** A path segment from an id: letters, digits, dash and underscore only. */
const safe = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, "_");

export function manifestFor(
  data: LinearData,
  options: { teamKeys: string[]; includeClosed: boolean; fetchedAt: string },
): Manifest {
  return {
    version: BUNDLE_VERSION,
    fetchedAt: options.fetchedAt,
    teamKeys: options.teamKeys,
    includeClosed: options.includeClosed,
    counts: {
      teams: data.teams.length,
      states: data.states.length,
      labels: data.labels.length,
      projects: data.projects.length,
      issues: data.issues.length,
      comments: data.issues.reduce((sum, issue) => sum + issue.comments.length, 0),
    },
  };
}

function write(dir: string, relative: string, text: string) {
  const path = join(dir, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Replaces `dir` with the bundle. */
export function writeBundle(dir: string, bundle: Bundle): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const issues: StoredIssue[] = bundle.data.issues.map((issue) => {
    const { description, comments, ...rest } = issue;
    const descriptionFile =
      description === null || description.trim() === ""
        ? null
        : `issues/${safe(issue.identifier)}.md`;
    if (descriptionFile !== null) write(dir, descriptionFile, description ?? "");
    return {
      ...rest,
      descriptionFile,
      comments: comments.map(({ body, ...comment }) => {
        const bodyFile = `comments/${safe(comment.id)}.md`;
        write(dir, bodyFile, body);
        return { ...comment, bodyFile };
      }),
    };
  });
  const stored: StoredData = { ...bundle.data, issues };
  write(dir, "manifest.json", `${JSON.stringify(bundle.manifest, null, 2)}\n`);
  write(dir, "linear.json", `${JSON.stringify(stored, null, 2)}\n`);
}

/** Reads a bundle back; throws a plain error naming the problem when it is missing or foreign. */
export function readBundle(dir: string): Bundle {
  let manifest: Manifest;
  let stored: StoredData;
  try {
    manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest;
    stored = JSON.parse(readFileSync(join(dir, "linear.json"), "utf8")) as StoredData;
  } catch {
    throw new Error(`No Linear bundle in ${dir}: run the prepare stage first.`);
  }
  if (manifest.version !== BUNDLE_VERSION) {
    throw new Error(
      `Bundle version ${manifest.version} is not supported (expected ${BUNDLE_VERSION}).`,
    );
  }
  const text = (relative: string) => readFileSync(join(dir, relative), "utf8");
  const issues: LinearIssue[] = stored.issues.map(({ descriptionFile, comments, ...rest }) => ({
    ...rest,
    description: descriptionFile === null ? null : text(descriptionFile),
    comments: comments.map(({ bodyFile, ...comment }) => ({ ...comment, body: text(bodyFile) })),
  }));
  return { manifest, data: { ...stored, issues } };
}
