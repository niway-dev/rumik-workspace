import type { DOCS_COPY } from "../../../lib/copy/docs";
import type { Localized } from "../../../lib/copy/messages";
import type { MenuEntry } from "../row-menu";
import type { DocsExplorerSectionView, DocTreeNodeView } from "./docs-explorer-sidebar";

/** What the doc and folder rows can do. The host writes; the menus are built here. */
export type DocsRowActions = {
  /** Why nothing can be written right now (offline), or null. */
  writeBlock: string | null;
  /** Adds "Open in new tab" when given (the desktop's tabs). */
  onOpenDocInNewTab?: (docId: string) => void;
  /** Saves a new title. Rejects with an `Error` whose message is shown next to the field. */
  onRenameDoc(docId: string, title: string): Promise<unknown>;
  onMoveDoc(docId: string, folderId: string | null): void;
  onDeleteDoc(docId: string): void;
  /** Why this doc cannot be deleted (it has a draft that is not saved), or null. */
  deleteDocBlock?: (docId: string) => string | null;
  /** Saves a new name. Rejects like `onRenameDoc`, also for a name a sibling already has. */
  onRenameFolder(folderId: string, name: string): Promise<unknown>;
  onDeleteFolder(folderId: string): void;
  /** Why this member cannot change the folders of a scope, or null. */
  folderBlock?: (scopeKey: string) => string | null;
};

type Words = Localized<typeof DOCS_COPY.rows>;

export type FolderOption = { id: string; label: string };

export function folderOptions(nodes: DocTreeNodeView[], above: string[] = []): FolderOption[] {
  return nodes.flatMap((node) => {
    if (node.kind !== "folder") return [];
    const chain = node.chain ?? [{ id: node.id, name: node.label }];
    const path = [...above];
    const own = chain.map((link) => {
      path.push(link.name);
      return { id: link.id, label: path.join(" / ") };
    });
    return [...own, ...folderOptions(node.children, path)];
  });
}

/** Where a doc sits in the explorer, as far as its menu cares. */
export type DocPlace = {
  /** Shared with the member by another team: its title, folder and existence are not theirs. */
  shared: boolean;
  folderId: string | null;
  folders: FolderOption[];
};

function folderOf(
  nodes: DocTreeNodeView[],
  docId: string,
  folderId: string | null,
): { folderId: string | null; shared: boolean } | null {
  for (const node of nodes) {
    if (node.kind === "folder") {
      const found = folderOf(node.children, docId, node.id);
      if (found !== null) return found;
    } else if (node.id === docId) {
      return { folderId, shared: node.kind === "shared" };
    }
  }
  return null;
}

export function docPlaceIn(sections: DocsExplorerSectionView[], docId: string): DocPlace | null {
  const ownFirst = [...sections].sort(
    (a, b) => Number(a.kind === "shared") - Number(b.kind === "shared"),
  );
  for (const section of ownFirst) {
    const found = folderOf(section.nodes, docId, null);
    if (found === null) continue;
    return {
      shared: found.shared || section.kind === "shared",
      folderId: found.folderId,
      folders: folderOptions(section.nodes),
    };
  }
  return null;
}

export function docMenuEntries({
  docId,
  place,
  actions,
  words,
  onOpen,
  onRename,
}: {
  docId: string;
  place: DocPlace;
  actions: DocsRowActions;
  words: Words;
  onOpen(): void;
  onRename(): void;
}): MenuEntry[] {
  const { onOpenDocInNewTab } = actions;
  const block = place.shared ? words.sharedBlock : actions.writeBlock;
  const deleteBlock = block ?? actions.deleteDocBlock?.(docId) ?? null;
  const nowhere = place.folders.length === 0 && place.folderId === null;
  const moveTo = (id: string | null, label: string): MenuEntry => ({
    kind: "item",
    id: id ?? "no-folder",
    label,
    disabled: id === place.folderId,
    onSelect: () => actions.onMoveDoc(docId, id),
  });
  const entries: MenuEntry[] = [{ kind: "item", id: "open", label: words.open, onSelect: onOpen }];
  if (onOpenDocInNewTab !== undefined) {
    entries.push({
      kind: "item",
      id: "open-new-tab",
      label: words.openInNewTab,
      onSelect: () => onOpenDocInNewTab(docId),
    });
  }
  entries.push(
    { kind: "separator", id: "after-open" },
    {
      kind: "item",
      id: "rename",
      label: words.rename,
      disabled: block !== null,
      hint: block ?? undefined,
      movesFocus: true,
      onSelect: onRename,
    },
    {
      kind: "submenu",
      id: "move-to-folder",
      label: words.moveToFolder,
      disabled: block !== null || nowhere,
      hint: block ?? (nowhere ? words.noFolders : undefined),
      entries: [
        moveTo(null, words.noFolder),
        ...place.folders.map((folder) => moveTo(folder.id, folder.label)),
      ],
    },
    { kind: "separator", id: "before-delete" },
    {
      kind: "item",
      id: "delete",
      label: words.delete,
      hint: deleteBlock ?? words.deleteHint,
      disabled: deleteBlock !== null,
      destructive: true,
      movesFocus: true,
      onSelect: () => actions.onDeleteDoc(docId),
    },
  );
  return entries;
}

/** The menu of a folder row. Folders do not go to the Trash, so only an empty one is deleted. */
export function folderMenuEntries({
  folder,
  scopeKey,
  actions,
  words,
  onNewDoc,
  onNewFolder,
  onRename,
}: {
  folder: { id: string; children: DocTreeNodeView[] };
  scopeKey: string;
  actions: DocsRowActions;
  words: Words;
  onNewDoc(): void;
  onNewFolder(): void;
  onRename(): void;
}): MenuEntry[] {
  const block = actions.writeBlock ?? actions.folderBlock?.(scopeKey) ?? null;
  const deleteBlock = block ?? (folder.children.length > 0 ? words.folderNotEmpty : null);
  return [
    {
      kind: "item",
      id: "new-doc",
      label: words.newDoc,
      disabled: actions.writeBlock !== null,
      hint: actions.writeBlock ?? undefined,
      movesFocus: true,
      onSelect: onNewDoc,
    },
    {
      kind: "item",
      id: "new-folder",
      label: words.newFolder,
      disabled: block !== null,
      hint: block ?? undefined,
      movesFocus: true,
      onSelect: onNewFolder,
    },
    {
      kind: "item",
      id: "rename",
      label: words.rename,
      disabled: block !== null,
      hint: block ?? undefined,
      movesFocus: true,
      onSelect: onRename,
    },
    { kind: "separator", id: "before-delete" },
    {
      kind: "item",
      id: "delete",
      label: words.deleteEmptyFolder,
      disabled: deleteBlock !== null,
      hint: deleteBlock ?? undefined,
      destructive: true,
      onSelect: () => actions.onDeleteFolder(folder.id),
    },
  ];
}
