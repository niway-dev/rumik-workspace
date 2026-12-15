/**
 * People in the Docs editor (`@`): who the writer may mention, how a mention is stored and what a
 * reader sees. The stored form is the versioned Markdown link of `@rumik/markdown/mentions`:
 *
 *   [@Ana](https://mention.rumik.invalid/v1/member/<memberId>)
 *
 * so there is no new schema node and an export or reimport keeps the identity. See that module for
 * the format. This file is the editor side:
 *
 * - {@link buildMemberMentionEntries} / {@link searchMemberMentions}: what the picker offers. Only
 *   rows the host passes in, only active members, matched by name (never by email, so a search
 *   cannot be used to probe who exists). Two people with one name show different context rows.
 * - {@link createMemberMentionProvider}: a `SuggestionProvider` for the `mention` trigger. Join it
 *   with the documents provider through `composeSuggestionProviders`.
 * - {@link insertMemberMention}: one transaction that replaces only the trigger text.
 * - {@link createMentionDomHandlers}: stops a click on a mention from navigating (the link is not
 *   a real address) and reports which member was activated.
 * - {@link createMentionDirectory}: the viewer's directory as the lookup that `resolveMention` and
 *   `rewriteMentionLabels` take, for a read-only view, an export or a renamed-member refresh.
 *
 * Authority stays with the host: `members` is what the server already lets the viewer read (for
 * example `listMembers`, whose `email` is admin-only). A mention grants no access and sends no
 * notification; it is text plus an id.
 */
import {
  classifyMentionHref,
  isMentionHref,
  MEMBER_ID,
  mentionHref,
  mentionLabel,
  type MentionDirectory,
} from "@rumik/markdown/mentions";
import type { Editor } from "@tiptap/react";
import type { DocRange } from "./editor-commands";
import { normalizeTitle } from "./editor-document-links";
import {
  defineSuggestionProvider,
  type SuggestionProvider,
  type SuggestionRequest,
} from "./editor-suggestions";

// ── What the host feeds in ───────────────────────────────────────────────────────────────────

/** A member as the viewer is allowed to see them (the shape of `listMembers`, plus teams). */
export type MemberDirectoryRow = {
  memberId: string;
  displayName: string;
  status: "active" | "suspended" | "removed";
  /** Present only when the viewer may read it (an admin). Shown, never searched. */
  email?: string | null;
  role?: string;
  /** Names of teams the viewer shares with this member. */
  teams?: readonly string[];
};

// ── Entries: what the viewer may mention ─────────────────────────────────────────────────────

export type MemberMentionEntry = {
  memberId: string;
  name: string;
  /** Context to tell people apart: shared teams, email when visible, role. */
  detail: string;
  /** More than one mentionable person has this name. */
  duplicateName: boolean;
};

const shortId = (memberId: string): string => `#${memberId.slice(-4)}`;

/**
 * The people the viewer may mention: active members with an id the link can carry, once each, by
 * name then id. Suspended and removed members are not offered (the host should not send removed
 * ones at all). A name two people share is flagged, and when their context is identical too, the
 * last characters of the id tell them apart.
 */
export function buildMemberMentionEntries(
  rows: readonly MemberDirectoryRow[],
): MemberMentionEntry[] {
  const seen = new Set<string>();
  const listed = rows
    .filter((row) => {
      if (row.status !== "active" || !MEMBER_ID.test(row.memberId) || seen.has(row.memberId)) {
        return false;
      }
      seen.add(row.memberId);
      return row.displayName.trim() !== "";
    })
    .map((row) => ({
      row,
      name: row.displayName.replace(/\s+/g, " ").trim(),
      detail: [row.teams?.join(", "), row.email ?? undefined, row.role]
        .filter((part): part is string => part !== undefined && part !== "")
        .join(" · "),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.row.memberId.localeCompare(b.row.memberId));

  const byName = new Map<string, number>();
  const byNameAndDetail = new Map<string, number>();
  for (const { name, detail } of listed) {
    const folded = normalizeTitle(name);
    byName.set(folded, (byName.get(folded) ?? 0) + 1);
    const combined = `${folded}\u0000${detail}`;
    byNameAndDetail.set(combined, (byNameAndDetail.get(combined) ?? 0) + 1);
  }
  return listed.map(({ row, name, detail }) => {
    const folded = normalizeTitle(name);
    const duplicateName = (byName.get(folded) ?? 0) > 1;
    const identical = (byNameAndDetail.get(`${folded}\u0000${detail}`) ?? 0) > 1;
    return {
      memberId: row.memberId,
      name,
      detail: identical ? [detail, shortId(row.memberId)].filter(Boolean).join(" · ") : detail,
      duplicateName,
    };
  });
}

export const DEFAULT_MENTION_RESULT_LIMIT = 6;

/**
 * Matches by name only: a name that starts with the query, then a word that does, then any
 * substring. An empty query lists the first few, so `@` alone never dumps the directory.
 * Accents and case are ignored.
 */
export function searchMemberMentions(
  entries: readonly MemberMentionEntry[],
  query: string,
  limit: number = DEFAULT_MENTION_RESULT_LIMIT,
): MemberMentionEntry[] {
  const needle = normalizeTitle(query);
  if (needle === "") return entries.slice(0, limit);
  const ranked: { entry: MemberMentionEntry; rank: number }[] = [];
  for (const entry of entries) {
    const name = normalizeTitle(entry.name);
    const rank = name.startsWith(needle)
      ? 0
      : name.split(" ").some((word) => word.startsWith(needle))
        ? 1
        : name.includes(needle)
          ? 2
          : -1;
    if (rank >= 0) ranked.push({ entry, rank });
  }
  // Array.sort is stable: entries keep their name order inside a rank.
  return ranked
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map(({ entry }) => entry);
}

/**
 * The viewer's directory as a lookup for `resolveMention` / `rewriteMentionLabels`. Suspended
 * members still resolve (they are in the directory); removed ones and anyone the host left out do
 * not, and a reader cannot tell which of those it was.
 */
export function createMentionDirectory(rows: readonly MemberDirectoryRow[]): MentionDirectory {
  const byId = new Map<string, string>();
  for (const row of rows) {
    if (row.status !== "removed" && !byId.has(row.memberId))
      byId.set(row.memberId, row.displayName);
  }
  return (memberId) => {
    const name = byId.get(memberId);
    return name === undefined ? undefined : { name };
  };
}

// ── Inserting ────────────────────────────────────────────────────────────────────────────────

/**
 * Replaces `range` (the typed `@query`) with the mention link and one plain space after it, in a
 * single transaction: one undo brings the typed text back, and typing on continues outside the
 * link. Returns false in a read-only editor or for an id the link cannot carry.
 */
export function insertMemberMention(
  editor: Editor,
  range: DocRange,
  member: { memberId: string; name: string },
): boolean {
  if (!editor.isEditable || !MEMBER_ID.test(member.memberId)) return false;
  return editor
    .chain()
    .focus()
    .insertContentAt(range, [
      {
        type: "text",
        text: mentionLabel(member.name),
        marks: [{ type: "link", attrs: { href: mentionHref(member.memberId) } }],
      },
      { type: "text", text: " " },
    ])
    .run();
}

// ── The picker ───────────────────────────────────────────────────────────────────────────────

export type MemberMentionProviderOptions = {
  /**
   * The people the viewer may see. May be async; honor `signal`. Return only what the server
   * lets this viewer read.
   */
  getMembers(
    context: SuggestionRequest,
  ): readonly MemberDirectoryRow[] | Promise<readonly MemberDirectoryRow[]>;
  triggers?: readonly string[];
  label?: string;
  limit?: number;
  /** Called after a mention was inserted. */
  onInserted?(member: { memberId: string; name: string }): void;
};

/**
 * `@` People. Rows carry the name as the label and the context line as the description; two
 * people with one name never look alike. Group id `people`, labeled `People`.
 */
export function createMemberMentionProvider(
  options: MemberMentionProviderOptions,
): SuggestionProvider {
  const limit = options.limit ?? DEFAULT_MENTION_RESULT_LIMIT;
  const find = (rows: readonly MemberDirectoryRow[], query: string) =>
    searchMemberMentions(buildMemberMentionEntries(rows), query, limit);
  return defineSuggestionProvider<MemberMentionEntry>({
    triggers: options.triggers ?? ["mention"],
    label: options.label ?? "People",
    groupLabels: { people: "People" },
    getItems(query, context) {
      const rows = options.getMembers(context);
      return Array.isArray(rows)
        ? find(rows, query)
        : (rows as Promise<readonly MemberDirectoryRow[]>).then((resolved) =>
            find(resolved, query),
          );
    },
    toOption: (entry) => ({
      id: `member:${entry.memberId}`,
      label: entry.name,
      ...(entry.detail === "" ? {} : { description: entry.detail }),
      group: "people",
    }),
    onSelect(entry, { editor, range }) {
      const member = { memberId: entry.memberId, name: entry.name };
      if (insertMemberMention(editor, range, member)) options.onInserted?.(member);
    },
  });
}

// ── In the editor view ───────────────────────────────────────────────────────────────────────

export type MentionActivation = {
  /** Null for a link under the mention host that is not a version 1 member (shown neutrally). */
  memberId: string | null;
};

type EditorView = Editor["view"];

/**
 * DOM handlers for the editor's `editorProps.handleDOMEvents`. A click or middle click on a
 * mention never navigates: its address is reserved and not real, and in a read-only editor the
 * browser would otherwise follow it. `onActivate` hears which member was activated, for a profile
 * card or nothing at all; it learns an id only, never a name.
 *
 *   useEditor({ editorProps: { handleDOMEvents: createMentionDomHandlers({ onActivate }) } })
 *
 * This file adds no ProseMirror plugin (web-ui depends on `@tiptap/react` only). To show another
 * reader the names from their own directory, load a copy of the document through
 * `rewriteMentionLabels(doc, createMentionDirectory(rows))` instead of decorating the live one.
 */
export function createMentionDomHandlers(
  options: { onActivate?: (target: MentionActivation) => void } = {},
): Record<"click" | "auxclick", (view: EditorView, event: Event) => boolean> {
  const handle = (_view: EditorView, event: Event): boolean => {
    const anchor = (event.target as Element | null)?.closest?.("a[href]");
    const href = anchor?.getAttribute("href");
    if (!href || !isMentionHref(href)) return false;
    event.preventDefault();
    const parsed = classifyMentionHref(href);
    options.onActivate?.({ memberId: parsed.kind === "mention" ? parsed.memberId : null });
    return true;
  };
  return { click: handle, auxclick: handle };
}
