import type {
  DocFolderRef,
  DocsExplorerSectionView,
  DocTreeNodeView,
} from "./docs-explorer-sidebar";
import { DOCS_COPY } from "../../../lib/copy/docs";
import type { Localized } from "../../../lib/copy/messages";

export type LocatedDoc = {
  key: string;
  /** The folder names above the doc, outermost first. Empty for a doc at the scope root. */
  folders: string[];
};

function search(nodes: DocTreeNodeView[], docId: string, trail: string[]): LocatedDoc | null {
  for (const node of nodes) {
    if (node.kind === "folder") {
      const found = search(node.children, docId, [...trail, node.label]);
      if (found !== null) return found;
    } else if (node.id === docId) {
      return { key: node.key, folders: trail };
    }
  }
  return null;
}

/** The doc key and folder path of `docId` in the explorer trees, or `null` when it is not listed. */
export function locateDoc(sections: DocsExplorerSectionView[], docId: string): LocatedDoc | null {
  for (const section of sections) {
    const found = search(section.nodes, docId, []);
    if (found !== null) return found;
  }
  return null;
}

/**
 * The header breadcrumb: `team / Docs / folder / key` for an open doc, `team / Docs / Knowledge
 * bank` on the table, `team / Docs` otherwise. `root` is the team key, or `Workspace`. An open doc
 * the explorer does not list (or not yet) ends the trail with `openDocLabel`.
 */
export function docsBreadcrumb(input: {
  root: string;
  tab: "editor" | "table";
  doc: LocatedDoc | null;
  openDocLabel?: string;
  words?: Localized<typeof DOCS_COPY.explorer>;
}): string[] {
  const words = input.words ?? DOCS_COPY.explorer;
  const base = [input.root, words.docs];
  if (input.tab === "table") return [...base, words.knowledgeBank];
  if (input.doc === null)
    return input.openDocLabel === undefined ? base : [...base, input.openDocLabel];
  return [...base, ...input.doc.folders, input.doc.key];
}

/** One block of the explorer: a scope as the member reads it. */
export type ExplorerGroup = {
  /** `private`, `team:<id>`, `workspace` or `shared`. */
  id: string;
  kind: DocsExplorerSectionView["kind"];
  /** The caption over the block. */
  caption: string;
  /** The scope's name in a sentence and in the accessible names of its actions. */
  name: string;
  /** Where its `+` and New folder file. Not used by `shared`, which is read-only. */
  scopeKey: string;
  /** The scope's live folders as rows, when the host provides them. */
  folders?: DocFolderRef[];
  /** Who can see its docs. */
  tip: string;
  nodes: DocTreeNodeView[];
};

/** `A`, `A and B`, `A, B and C`. */
function listNames(names: string[], and: string): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}`;
}

/** The docs shared into several teams as one list by title; `edit` wins over `view`. */
function mergeShared(sections: DocsExplorerSectionView[]): DocTreeNodeView[] {
  const byId = new Map<string, DocTreeNodeView>();
  for (const node of sections.flatMap((section) => section.nodes)) {
    const known = byId.get(node.id);
    if (known === undefined || (node.kind === "shared" && node.role === "edit")) {
      byId.set(node.id, node);
    }
  }
  return [...byId.values()].sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
  );
}

/**
 * The explorer's blocks in reading order: Private, each team, Workspace, then every doc shared
 * with the member's teams under one `Shared with me`.
 */
export function arrangeExplorerSections(
  sections: DocsExplorerSectionView[],
  words: Localized<typeof DOCS_COPY.explorer> = DOCS_COPY.explorer,
): ExplorerGroup[] {
  const of = (kind: DocsExplorerSectionView["kind"]) =>
    sections.filter((section) => section.kind === kind);
  const teamName = (section: DocsExplorerSectionView) => section.teamName ?? section.title;
  const shared = of("shared");
  const [firstShared] = shared;
  return [
    ...of("drafts").map(
      (section): ExplorerGroup => ({
        id: "private",
        kind: "drafts",
        caption: words.privateCaption,
        name: words.private,
        scopeKey: section.scopeKey,
        tip: words.onlyYou,
        ...(section.folders === undefined ? {} : { folders: section.folders }),
        nodes: section.nodes,
      }),
    ),
    ...of("team").map(
      (section): ExplorerGroup => ({
        id: section.scopeKey,
        kind: "team",
        caption: teamName(section),
        name: teamName(section),
        scopeKey: section.scopeKey,
        tip: words.teamTip({ name: teamName(section) }),
        ...(section.folders === undefined ? {} : { folders: section.folders }),
        nodes: section.nodes,
      }),
    ),
    ...of("workspace").map(
      (section): ExplorerGroup => ({
        id: "workspace",
        kind: "workspace",
        caption: words.workspace,
        name: words.workspace,
        scopeKey: section.scopeKey,
        tip: words.workspaceTip,
        ...(section.folders === undefined ? {} : { folders: section.folders }),
        nodes: section.nodes,
      }),
    ),
    ...(firstShared === undefined
      ? []
      : [
          {
            id: "shared",
            kind: "shared" as const,
            caption: words.sharedWithMe,
            name: words.sharedWithMe,
            scopeKey: firstShared.scopeKey,
            tip: words.sharedTip({ names: listNames(shared.map(teamName), words.and) }),
            nodes: mergeShared(shared),
          },
        ]),
  ];
}

/**
 * The quiet line that stands for the empty scopes, split around their names (each name is a
 * button): `join[i]` goes before name `i`, `tail` after the last one.
 */
export function emptyScopesLine(
  names: string[],
  words: Localized<typeof DOCS_COPY.explorer> = DOCS_COPY.explorer,
): { join: string[]; tail: string } {
  return {
    join: names.map((_, index) =>
      index === 0 ? "" : index === names.length - 1 ? ` ${words.and} ` : ", ",
    ),
    tail: names.length === 1 ? ` ${words.oneEmpty}` : ` ${words.manyEmpty}`,
  };
}
