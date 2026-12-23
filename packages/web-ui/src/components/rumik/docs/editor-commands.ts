/**
 * The `/` command catalog of the Docs editor: what each entry is called, how it is found, when it
 * is valid in the current block, and what it does to the document.
 *
 * Block commands run on the schema the editor already has. Commands that need another surface (a
 * document picker, a creation dialog, a URL prompt) are *actions*: they show only when the host
 * supplies a handler, so the menu never offers something that would do nothing.
 */
import type { Editor } from "@tiptap/react";
import { getSuggestionController } from "./editor-interactions";

export type EditorCommandId =
  | "text"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "heading-4"
  | "heading-5"
  | "heading-6"
  | "bulleted-list"
  | "numbered-list"
  | "todo-list"
  | "quote"
  | "divider"
  | "code-block"
  | "terminal"
  | "table"
  | "callout"
  | "link-document"
  | "new-document"
  | "mention-person"
  | "tag"
  | "link"
  | "image-url"
  | "voice-recording"
  | "meeting-recording";

export type EditorCommandGroup = "capture" | "text" | "lists" | "blocks" | "insert" | "link";

/** Order the groups appear in. */
export const COMMAND_GROUP_ORDER: readonly EditorCommandGroup[] = [
  "capture",
  "text",
  "lists",
  "blocks",
  "insert",
  "link",
];

/** A catalog entry. Plain data: the picker maps `id` to an icon, the host may translate `label`. */
export type EditorCommandItem = {
  id: EditorCommandId;
  group: EditorCommandGroup;
  label: string;
  description: string;
  /** Extra words the search matches (`h1`, `bullet`, `checkbox`). */
  aliases: readonly string[];
  /** The typed Markdown equivalent, shown beside the name and matched by search. */
  syntax?: string;
  /** `block` changes the document by itself; `action` needs a host handler. */
  kind: "block" | "action";
};

/** Words a host may replace to localize an entry. Anything left out keeps its English default. */
export type EditorCommandLabels = Partial<
  Record<EditorCommandId, Partial<Pick<EditorCommandItem, "label" | "description" | "aliases">>>
>;

const heading = (level: number, aliases: string[] = []): EditorCommandItem => ({
  id: `heading-${level}` as EditorCommandId,
  group: "text",
  label: `Heading ${level}`,
  description: level <= 4 ? "Section title" : "Minor section title",
  aliases: [`h${level}`, "title", "header", ...aliases],
  syntax: `${"#".repeat(level)} `,
  kind: "block",
});

const CATALOG: readonly EditorCommandItem[] = [
  {
    id: "voice-recording",
    group: "capture",
    label: "Voice recording",
    description: "Record your voice and transcribe it",
    aliases: ["voice", "record", "dictate", "mic", "audio"],
    syntax: "/voice",
    kind: "action",
  },
  {
    id: "meeting-recording",
    group: "capture",
    label: "Meeting recording",
    description: "Record your mic and the call audio",
    aliases: ["meeting", "record", "call", "transcribe"],
    syntax: "/meeting",
    kind: "action",
  },
  {
    id: "text",
    group: "text",
    label: "Text",
    description: "Plain paragraph",
    aliases: ["paragraph", "plain", "p"],
    kind: "block",
  },
  heading(1),
  heading(2),
  heading(3),
  heading(4),
  heading(5),
  heading(6),
  {
    id: "bulleted-list",
    group: "lists",
    label: "Bulleted list",
    description: "A list of points",
    aliases: ["bullet", "ul", "unordered"],
    syntax: "- ",
    kind: "block",
  },
  {
    id: "numbered-list",
    group: "lists",
    label: "Numbered list",
    description: "A list in order",
    aliases: ["ordered", "ol", "number"],
    syntax: "1. ",
    kind: "block",
  },
  {
    id: "todo-list",
    group: "lists",
    label: "To-do list",
    description: "Track tasks with checkboxes",
    aliases: ["task", "checkbox", "checklist", "todo"],
    syntax: "- [ ] ",
    kind: "block",
  },
  {
    id: "quote",
    group: "blocks",
    label: "Quote",
    description: "Set a passage apart",
    aliases: ["blockquote", "cite"],
    syntax: "> ",
    kind: "block",
  },
  {
    id: "divider",
    group: "blocks",
    label: "Divider",
    description: "A horizontal rule",
    aliases: ["hr", "rule", "separator", "line"],
    syntax: "---",
    kind: "block",
  },
  {
    id: "code-block",
    group: "blocks",
    label: "Code block",
    description: "Monospaced code",
    aliases: ["code", "snippet", "pre"],
    syntax: "```",
    kind: "block",
  },
  {
    id: "terminal",
    group: "blocks",
    label: "Terminal",
    description: "Shell commands to copy and run",
    aliases: ["bash", "shell", "sh", "cli", "console", "command"],
    syntax: "```bash",
    kind: "block",
  },
  {
    id: "table",
    group: "insert",
    label: "Table",
    description: "Two columns, header row first",
    aliases: ["grid", "columns"],
    kind: "block",
  },
  {
    id: "callout",
    group: "insert",
    label: "Callout",
    description: "Highlight a note",
    aliases: ["note", "info", "alert", "admonition"],
    syntax: "> [!NOTE]",
    kind: "block",
  },
  {
    id: "link-document",
    group: "link",
    label: "Link to document",
    description: "Reference another document",
    aliases: ["doc", "wiki", "reference", "page"],
    syntax: "@ or [[",
    kind: "action",
  },
  {
    id: "new-document",
    group: "link",
    label: "New document",
    description: "Create a document and link it",
    aliases: ["new", "create", "page"],
    syntax: "/new",
    kind: "action",
  },
  {
    id: "mention-person",
    group: "link",
    label: "Mention person",
    description: "Reference a member",
    aliases: ["people", "member", "user", "at"],
    syntax: "@",
    kind: "action",
  },
  {
    id: "tag",
    group: "link",
    label: "Tag",
    description: "Label this document in the text",
    aliases: ["hashtag", "label", "topic"],
    syntax: "#",
    kind: "action",
  },
  {
    id: "link",
    group: "link",
    label: "Link",
    description: "Link the selected text to a URL",
    aliases: ["url", "href", "hyperlink"],
    syntax: "[text](url)",
    kind: "action",
  },
  {
    id: "image-url",
    group: "insert",
    label: "Image from URL",
    description: "Embed an image by address",
    aliases: ["picture", "photo", "img"],
    syntax: "![alt](url)",
    kind: "action",
  },
];

/** A range of the document, as ProseMirror positions. */
export type DocRange = { from: number; to: number };

/** What a host action receives. `range` is the trigger text (`/` and its query) to replace. */
export type CommandActionContext = { editor: Editor; range: DocRange };

/** Handlers for commands that need another surface. A missing one hides that entry. */
export type EditorCommandActions = Partial<
  Record<
    | "link-document"
    | "new-document"
    | "mention-person"
    | "tag"
    | "link"
    | "image-url"
    | "voice-recording"
    | "meeting-recording",
    (context: CommandActionContext) => void
  >
>;

export type BuildCommandsOptions = {
  labels?: EditorCommandLabels;
  actions?: EditorCommandActions;
  /** Trigger ids active on the editor. `link-document`, `mention-person` and `tag` reopen one. */
  triggerIds?: readonly string[];
};

/** Actions that the editor can do by itself: they type a trigger character so its picker opens. */
const RESTART_TRIGGER: Partial<Record<EditorCommandId, { triggerId: string; char: string }>> = {
  "link-document": { triggerId: "mention", char: "@" },
  "mention-person": { triggerId: "mention", char: "@" },
  tag: { triggerId: "tag", char: "#" },
};

/** The text of a command: the catalog entry with the host's words laid over it. */
function localized(
  item: EditorCommandItem,
  labels: EditorCommandLabels | undefined,
): EditorCommandItem {
  const override = labels?.[item.id];
  return override ? { ...item, ...stripUndefined(override) } : item;
}

function stripUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** Whether the document can take this command at the caret, without changing it. */
function isValidHere(editor: Editor, id: EditorCommandId): boolean {
  if (!editor.isEditable) return false;
  const can = editor.can();
  const { $from } = editor.state.selection;
  const inTable = editor.isActive("table");
  switch (id) {
    case "text":
      // Offer it where it changes something: a heading, a code block, or anything wrapped.
      return $from.parent.type.name !== "paragraph" || $from.depth > 1;
    case "heading-1":
    case "heading-2":
    case "heading-3":
    case "heading-4":
    case "heading-5":
    case "heading-6": {
      const level = Number(id.slice(-1));
      return !editor.isActive("heading", { level }) && can.setNode("heading", { level });
    }
    case "bulleted-list":
      return !editor.isActive("bulletList") && can.toggleBulletList();
    case "numbered-list":
      return !editor.isActive("orderedList") && can.toggleOrderedList();
    case "todo-list":
      return !editor.isActive("taskList") && can.toggleTaskList();
    case "quote":
      return !editor.isActive("blockquote") && can.toggleBlockquote();
    case "divider":
      return !inTable && can.setHorizontalRule();
    case "code-block":
      return !editor.isActive("codeBlock") && can.setCodeBlock();
    case "terminal":
      return !editor.isActive("codeBlock") && can.setCodeBlock({ language: TERMINAL_LANGUAGE });
    case "table":
      return !inTable && !editor.isActive("callout") && can.insertTable(TABLE_OPTIONS);
    case "callout":
      return !editor.isActive("callout") && !inTable && can.wrapIn("callout");
    default:
      return true;
  }
}

/**
 * The entries valid at the caret, localized, in menu order. A read-only editor gets none. Actions
 * appear only when the host supplies a handler (or, for `@` and `#`, when that trigger exists).
 */
export function buildCommandItems(
  editor: Editor,
  options: BuildCommandsOptions = {},
): EditorCommandItem[] {
  if (!editor.isEditable) return [];
  const { actions = {}, labels, triggerIds = [] } = options;
  return CATALOG.filter((item) => {
    if (item.kind === "action") {
      const restart = RESTART_TRIGGER[item.id];
      const handled = (actions as Record<string, unknown>)[item.id] !== undefined;
      if (!handled && !(restart && triggerIds.includes(restart.triggerId))) return false;
    }
    return isValidHere(editor, item.id);
  }).map((item) => localized(item, labels));
}

/** What the catalog calls a command, for another surface that offers it (the block menu). */
export const commandLabel = (id: EditorCommandId): string =>
  CATALOG.find((item) => item.id === id)?.label ?? id;

/** Lower-case, accents removed, so `título` matches `titulo`. */
export function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .trim();
}

/**
 * Items matching `query`, best first. Matches the localized name, aliases and typed syntax, with
 * every word of the query required. A name that starts with the query beats one that contains it,
 * which beats an alias. An empty query keeps the catalog order.
 */
export function filterCommands(
  items: readonly EditorCommandItem[],
  query: string,
): EditorCommandItem[] {
  const words = normalizeSearch(query).split(/\s+/u).filter(Boolean);
  if (words.length === 0) return [...items];
  const scored: { item: EditorCommandItem; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const name = normalizeSearch(item.label);
    const aliases = item.aliases.map(normalizeSearch);
    const syntax = normalizeSearch(item.syntax ?? "");
    let total = 0;
    for (const word of words) {
      let score = 0;
      if (name.startsWith(word)) score = 4;
      else if (name.split(/\s+/u).some((part) => part.startsWith(word))) score = 3;
      else if (aliases.some((alias) => alias.startsWith(word))) score = 2;
      else if (
        name.includes(word) ||
        aliases.some((alias) => alias.includes(word)) ||
        syntax.includes(word)
      )
        score = 1;
      if (score === 0) return;
      total += score;
    }
    scored.push({ item, score: total, index });
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map(({ item }) => item);
}

/** The fence language `/terminal` writes: a shell snippet, copied with the block header. */
const TERMINAL_LANGUAGE = "bash";
/** A new table is small: it grows from its edges (`table-controls.tsx`) or with Tab. */
const TABLE_OPTIONS = { rows: 2, cols: 2, withHeaderRow: true } as const;

/**
 * Applies a command in place of `range`, the trigger text. One transaction, so one undo restores
 * the typed `/query`. Returns false when it did nothing (a stale range, a read-only editor, or a
 * conversion the document refused); the text is then left as it was.
 */
export function runEditorCommand(
  editor: Editor,
  id: EditorCommandId,
  range: DocRange,
  options: Pick<BuildCommandsOptions, "actions"> = {},
): boolean {
  if (!editor.isEditable) return false;
  const size = editor.state.doc.content.size;
  if (range.from < 0 || range.to > size || range.from > range.to) return false;

  const handler = (
    options.actions as Record<string, ((c: CommandActionContext) => void) | undefined> | undefined
  )?.[id];
  if (handler) {
    handler({ editor, range });
    return true;
  }
  const restart = RESTART_TRIGGER[id];
  if (restart) {
    const ok = editor.chain().focus().insertContentAt(range, restart.char).run();
    if (ok) getSuggestionController(editor)?.openTriggerAt(restart.triggerId, range.from);
    return ok;
  }

  // `chain().run()` dispatches its transaction even when one command in it refused, which would
  // leave the typed `/query` deleted and nothing converted. A dry run on `can()` (no dispatch)
  // proves the whole chain first, so a refused conversion leaves the text as it was.
  const dryRun = convert(editor.can().chain().focus(), id, range);
  if (dryRun === null || !dryRun.run()) return false;
  return convert(editor.chain().focus(), id, range)?.run() ?? false;
}

type EditorChain = ReturnType<Editor["chain"]>;

/** The chain that deletes the trigger and converts the block for `id`, or null for an unknown id. */
function convert(start: EditorChain, id: EditorCommandId, range: DocRange): EditorChain | null {
  const chain = start
    .command(({ tr }) => {
      tr.setMeta("closeHistory$", true);
      return true;
    })
    .deleteRange(range);
  switch (id) {
    case "text":
      return chain.clearNodes();
    case "heading-1":
    case "heading-2":
    case "heading-3":
    case "heading-4":
    case "heading-5":
    case "heading-6":
      return chain.setNode("heading", { level: Number(id.slice(-1)) });
    case "bulleted-list":
      return chain.toggleBulletList();
    case "numbered-list":
      return chain.toggleOrderedList();
    case "todo-list":
      return chain.toggleTaskList();
    case "quote":
      return chain.toggleBlockquote();
    case "divider":
      return chain.setHorizontalRule();
    case "code-block":
      return chain.setCodeBlock();
    case "terminal":
      return chain.setCodeBlock({ language: TERMINAL_LANGUAGE });
    case "table":
      return chain.insertTable(TABLE_OPTIONS);
    case "callout":
      return chain.wrapIn("callout", { kind: "note" });
    default:
      return null;
  }
}
