import type { DocsExplorerSectionView, DocTreeNodeView } from "./docs-explorer-sidebar";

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
}): string[] {
  const base = [input.root, "Docs"];
  if (input.tab === "table") return [...base, "Knowledge bank"];
  if (input.doc === null)
    return input.openDocLabel === undefined ? base : [...base, input.openDocLabel];
  return [...base, ...input.doc.folders, input.doc.key];
}
