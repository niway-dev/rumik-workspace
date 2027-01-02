import type { SpecDocCandidate } from "./explorer";
import { MAX_ISSUE_DOC_IDS, type IssueDocsState } from "./issue-docs";
import { docKeyNumber } from "./path";

export type AddDocsEntryId = "all" | "team" | "workspace" | "shared" | `tag:${string}`;

export type AddDocsEntry = {
  id: AddDocsEntryId;
  tag?: string;
  count: number;
};

export type AddDocsRow = { doc: SpecDocCandidate; attached: boolean };

export type AddDocsGroup = {
  id: string;
  kind: "team" | "workspace" | "shared" | "folder";
  folderPath: string[];
  rows: AddDocsRow[];
};

export type AddDocsView = {
  selected: AddDocsEntryId;
  places: AddDocsEntry[];
  tags: AddDocsEntry[];
  groups: AddDocsGroup[];
  matchesInAll: number;
  empty: "entry" | "all" | null;
  unavailableLink: boolean;
};

export type AddDocsInput = {
  candidates: readonly SpecDocCandidate[];
  linkedIds: readonly string[];
  selected: AddDocsEntryId;
  search: string;
  teamNames?: Readonly<Record<string, string>>;
  workspaceSlug?: string | undefined;
};

const DOC_PATH = /^\/w\/([^/]+)(?:\/team\/[^/]+)?\/docs\/?$/;

export function rumikDocLink(text: string): { slug: string; docId: string } | null {
  const value = text.trim();
  if (!/^(https?:\/\/|\/w\/)\S+$/i.test(value)) return null;
  try {
    const url = new URL(value, "http://rumik.invalid");
    const slug = DOC_PATH.exec(url.pathname)?.[1];
    const docId = url.searchParams.get("doc");
    if (slug === undefined || docId === null || docId === "") return null;
    return { slug: decodeURIComponent(slug), docId };
  } catch {
    return null;
  }
}

export function newDocTitleFromSearch(search: string): string {
  const value = search.trim();
  if (rumikDocLink(value) !== null) return "";
  if (/^https?:\/\/\S+$/i.test(value) || /^doc[\s-]*\d+$/i.test(value)) return "";
  return value;
}

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase();

const numberOf = (doc: SpecDocCandidate) => docKeyNumber(doc.key) ?? 0;

function matchesSearch(
  doc: SpecDocCandidate,
  search: string,
  teamNames: Readonly<Record<string, string>>,
): boolean {
  const number = numberOf(doc);
  if (docKeyNumber(search) === number) return true;
  const sourceTeam = doc.source === "shared" ? (teamNames[doc.teamId ?? ""] ?? "") : "";
  const texts = [
    doc.title,
    doc.folderPath.join(" / "),
    doc.folderPath.join("/"),
    sourceTeam,
    ...doc.tags,
  ].map(fold);
  return fold(search)
    .split(/\s+/)
    .filter((word) => word !== "")
    .every((word) => {
      if (docKeyNumber(word) === number) return true;
      const bare = word.startsWith("#") && word.length > 1 ? word.slice(1) : word;
      return texts.some((text) => text.includes(bare));
    });
}

function inEntry(doc: SpecDocCandidate, entry: AddDocsEntryId): boolean {
  if (entry === "all") return true;
  if (entry === "team" || entry === "workspace" || entry === "shared") return doc.source === entry;
  return doc.tags.includes(entry.slice("tag:".length));
}

const compareText = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

function compareDocs(a: SpecDocCandidate, b: SpecDocCandidate): number {
  const depth = Math.max(a.folderPath.length, b.folderPath.length);
  if (a.folderPath.length === 0 || b.folderPath.length === 0) {
    if (a.folderPath.length !== b.folderPath.length) return a.folderPath.length === 0 ? 1 : -1;
  }
  for (let index = 0; index < depth; index += 1) {
    const left = a.folderPath[index];
    const right = b.folderPath[index];
    if (left === right) continue;
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    const order = compareText(left, right);
    if (order !== 0) return order;
  }
  return numberOf(a) - numberOf(b);
}

function groupsOf(rows: AddDocsRow[], selected: AddDocsEntryId): AddDocsGroup[] {
  const sorted = [...rows].sort((a, b) => compareDocs(a.doc, b.doc));
  const oneScope =
    (selected === "team" || selected === "workspace") &&
    rows.every((row) => row.doc.source === selected);
  if (oneScope) {
    const byFolder = new Map<string, AddDocsGroup>();
    for (const row of sorted) {
      const id = `folder:${JSON.stringify(row.doc.folderPath)}`;
      const group = byFolder.get(id) ?? {
        id,
        kind: "folder" as const,
        folderPath: row.doc.folderPath,
        rows: [],
      };
      group.rows.push(row);
      byFolder.set(id, group);
    }
    return [...byFolder.values()];
  }
  return (["team", "workspace", "shared"] as const)
    .map((kind) => ({
      id: kind,
      kind,
      folderPath: [],
      rows: sorted.filter((row) => row.doc.source === kind),
    }))
    .filter((group) => group.rows.length > 0);
}

// See docs/features/issues.md (Add document).
export function addDocsView({
  candidates,
  linkedIds,
  selected,
  search,
  teamNames = {},
  workspaceSlug,
}: AddDocsInput): AddDocsView {
  const query = search.trim();
  const link = rumikDocLink(query);
  const linked = new Set(linkedIds);
  const linkedDoc =
    link === null || link.slug !== workspaceSlug
      ? undefined
      : candidates.find((doc) => doc.id === link.docId);

  const matches =
    link !== null
      ? linkedDoc === undefined
        ? []
        : [linkedDoc]
      : query === ""
        ? candidates
        : candidates.filter((doc) => matchesSearch(doc, query, teamNames));
  const under = (entry: AddDocsEntryId) =>
    link !== null ? matches : matches.filter((doc) => inEntry(doc, entry));
  const holds = (entry: AddDocsEntryId) => candidates.some((doc) => inEntry(doc, entry));
  const entryOf = (id: AddDocsEntryId): AddDocsEntry => ({ id, count: under(id).length });

  const places = (["all", "team", "workspace", "shared"] as const)
    .filter((id) => id === "all" || holds(id))
    .map(entryOf);

  const totals = new Map<string, number>();
  for (const doc of candidates) {
    for (const tag of doc.tags) totals.set(tag, (totals.get(tag) ?? 0) + 1);
  }
  const tags = [...totals]
    .sort(([a, left], [b, right]) => right - left || compareText(a, b))
    .map(([tag]): AddDocsEntry => ({ ...entryOf(`tag:${tag}`), tag }));

  const inEffect = [...places, ...tags].some((entry) => entry.id === selected) ? selected : "all";
  const shown = under(inEffect);

  return {
    selected: inEffect,
    places,
    tags,
    groups: groupsOf(
      shown.map((doc) => ({ doc, attached: linked.has(doc.id) })),
      inEffect,
    ),
    matchesInAll: matches.length,
    empty: shown.length > 0 ? null : matches.length > 0 ? "entry" : "all",
    unavailableLink: link !== null && linkedDoc === undefined,
  };
}

export function freeIssueDocSlots(state: IssueDocsState): number {
  const attachments = state.docIds?.length ?? 0;
  const noDocument = (state.specDocId ?? null) === null && attachments === 0;
  return Math.max(0, MAX_ISSUE_DOC_IDS - attachments) + (noDocument ? 1 : 0);
}
