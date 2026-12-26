import {
  ArrowRight,
  ExternalLink,
  FilePlus,
  FileText,
  Folder,
  FolderPlus,
  FolderX,
  Pencil,
  Trash2,
} from "lucide-react";
import { createElement, type ReactNode } from "react";
import { MAX_FOLDER_DEPTH } from "@rumik/domain/docs";
import type { DOCS_COPY } from "../../../lib/copy/docs";
import type { Localized } from "../../../lib/copy/messages";
import type { MenuEntry } from "../row-menu";
import type {
  DocFolderRef,
  DocsExplorerSectionView,
  DocTreeNodeView,
} from "./docs-explorer-sidebar";

const ICON = 14;

const icon = (Glyph: typeof Folder): ReactNode =>
  createElement(Glyph, { size: ICON, "aria-hidden": true });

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
  onMoveFolder(folderId: string, parentFolderId: string | null): void;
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
    icon: id === null ? icon(FolderX) : icon(Folder),
    disabled: id === place.folderId,
    onSelect: () => actions.onMoveDoc(docId, id),
  });
  const entries: MenuEntry[] = [
    {
      kind: "item",
      id: "open",
      label: words.open,
      icon: icon(FileText),
      onSelect: onOpen,
    },
  ];
  if (onOpenDocInNewTab !== undefined) {
    entries.push({
      kind: "item",
      id: "open-new-tab",
      label: words.openInNewTab,
      icon: icon(ExternalLink),
      onSelect: () => onOpenDocInNewTab(docId),
    });
  }
  entries.push(
    { kind: "separator", id: "after-open" },
    {
      kind: "item",
      id: "rename",
      label: words.rename,
      icon: icon(Pencil),
      disabled: block !== null,
      hint: block ?? undefined,
      movesFocus: true,
      onSelect: onRename,
    },
    {
      kind: "submenu",
      id: "move-to-folder",
      label: words.moveToFolder,
      icon: icon(ArrowRight),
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
      icon: icon(Trash2),
      hint: deleteBlock ?? undefined,
      trailing: deleteBlock === null ? words.deleteHint : undefined,
      disabled: deleteBlock !== null,
      destructive: true,
      movesFocus: true,
      onSelect: () => actions.onDeleteDoc(docId),
    },
  );
  return entries;
}

function folderPath(folders: ReadonlyMap<string, DocFolderRef>, id: string): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let current: string | undefined = id;
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    const folder = folders.get(current);
    if (folder === undefined) break;
    names.unshift(folder.name);
    current = folder.parentFolderId;
  }
  return names.join(" / ");
}

function folderDepth(folders: ReadonlyMap<string, DocFolderRef>, id: string): number {
  let depth = 1;
  const seen = new Set<string>([id]);
  let parent = folders.get(id)?.parentFolderId;
  while (parent !== undefined && !seen.has(parent)) {
    seen.add(parent);
    depth += 1;
    parent = folders.get(parent)?.parentFolderId;
  }
  return depth;
}

function folderHeight(
  folders: readonly DocFolderRef[],
  id: string,
  seen: ReadonlySet<string> = new Set(),
): number {
  const next = new Set(seen).add(id);
  const children = folders.filter((folder) => folder.parentFolderId === id && !next.has(folder.id));
  if (children.length === 0) return 1;
  return 1 + Math.max(...children.map((child) => folderHeight(folders, child.id, next)));
}

function subtreeIds(folders: readonly DocFolderRef[], id: string): Set<string> {
  const ids = new Set<string>([id]);
  let added = true;
  while (added) {
    added = false;
    for (const folder of folders) {
      if (
        folder.parentFolderId !== undefined &&
        ids.has(folder.parentFolderId) &&
        !ids.has(folder.id)
      ) {
        ids.add(folder.id);
        added = true;
      }
    }
  }
  return ids;
}

/** The menu of a folder row. Folders do not go to the Trash, so only an empty one is deleted. */
export function folderMenuEntries({
  folder,
  folders = [],
  scopeKey,
  actions,
  words,
  onNewDoc,
  onNewFolder,
  onRename,
}: {
  folder: {
    id: string;
    children: DocTreeNodeView[];
    chain?: { id: string; name: string }[];
  };
  /** See docs/features/docs-bank.md */
  folders?: readonly DocFolderRef[];
  scopeKey: string;
  actions: DocsRowActions;
  words: Words;
  onNewDoc(): void;
  onNewFolder(): void;
  onRename(): void;
}): MenuEntry[] {
  const block = actions.writeBlock ?? actions.folderBlock?.(scopeKey) ?? null;
  const deleteBlock = block ?? (folder.children.length > 0 ? words.folderNotEmpty : null);
  const byId = new Map(folders.map((entry) => [entry.id, entry] as const));
  const currentParentId = byId.get(folder.id)?.parentFolderId ?? folder.chain?.at(-2)?.id ?? null;
  const excluded = subtreeIds(folders, folder.id);
  const height = folderHeight(folders, folder.id);
  const depthLimit = words.depthLimit({ max: MAX_FOLDER_DEPTH });
  const tooDeep = (targetDepth: number) => targetDepth + height > MAX_FOLDER_DEPTH;
  const target = (id: string | null, label: string, depth: number, icon: ReactNode): MenuEntry => {
    const isCurrent = id === currentParentId;
    const deep = tooDeep(depth);
    return {
      kind: "item",
      id: id ?? "no-folder",
      label,
      icon,
      disabled: block !== null || isCurrent || deep,
      trailing: isCurrent ? words.hereNow : undefined,
      hint: !isCurrent && deep ? depthLimit : undefined,
      onSelect: () => actions.onMoveFolder(folder.id, id),
    };
  };
  const siblings = folders.filter((entry) => !excluded.has(entry.id));
  const moveEntries: MenuEntry[] = [
    target(null, words.noFolder, 0, icon(FolderX)),
    ...siblings
      .map((entry) => ({
        id: entry.id,
        label: folderPath(byId, entry.id),
        depth: folderDepth(byId, entry.id),
      }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }))
      .map((entry) => target(entry.id, entry.label, entry.depth, icon(Folder))),
  ];
  const noTarget = siblings.length === 0 && currentParentId === null;
  return [
    {
      kind: "item",
      id: "new-doc",
      label: words.newDoc,
      icon: icon(FilePlus),
      disabled: actions.writeBlock !== null,
      hint: actions.writeBlock ?? undefined,
      movesFocus: true,
      onSelect: onNewDoc,
    },
    {
      kind: "item",
      id: "new-folder",
      label: words.newFolder,
      icon: icon(FolderPlus),
      disabled: block !== null,
      hint: block ?? undefined,
      movesFocus: true,
      onSelect: onNewFolder,
    },
    { kind: "separator", id: "after-new" },
    {
      kind: "item",
      id: "rename",
      label: words.rename,
      icon: icon(Pencil),
      disabled: block !== null,
      hint: block ?? undefined,
      movesFocus: true,
      onSelect: onRename,
    },
    {
      kind: "submenu",
      id: "move-to-folder",
      label: words.moveToFolder,
      icon: icon(ArrowRight),
      disabled: block !== null || noTarget,
      hint: block ?? (noTarget ? words.noFolders : undefined),
      entries: moveEntries,
    },
    { kind: "separator", id: "before-delete" },
    {
      kind: "item",
      id: "delete",
      label: words.deleteEmptyFolder,
      icon: icon(Trash2),
      disabled: deleteBlock !== null,
      hint: deleteBlock ?? undefined,
      destructive: true,
      onSelect: () => actions.onDeleteFolder(folder.id),
    },
  ];
}
