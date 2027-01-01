/**
 * People in the Docs editor (`@`): who the writer may mention, how a mention is stored and what a
 * reader sees. The stored form is the versioned Markdown link of `@rumik/markdown/mentions`:
 *
 *   [@member](https://mention.rumik.invalid/v1/member/<memberId>)
 *
 * so there is no new schema node and an export or reimport keeps the identity. The stored text is
 * always the neutral `@member`: the member's display name is NEVER written into the body (JSON,
 * Markdown, mirror), so a rename or a hidden member cannot leak through a saved document. Names are
 * painted at view time only, from the viewer's own directory, by `MemberMentionView`
 * (`./editor-member-mention-view`). See `@rumik/markdown/mentions` for the format. This file is
 * the editor side:
 *
 * - {@link buildMemberMentionEntries} / {@link searchMemberMentions}: what the picker offers. Only
 *   rows the host passes in, only active members, matched by name or username (never by email, so a
 *   search cannot be used to probe who exists). Two people with one name show different context rows.
 * - {@link createMemberMentionProvider}: a `SuggestionProvider` for the `mention` trigger. Join it
 *   with the documents provider through `composeSuggestionProviders`.
 * - {@link insertMemberMention}: one transaction, its own undo step, that replaces only the trigger
 *   text with the neutral link.
 * - {@link createMentionDomHandlers}: stops a click on a mention (the stored link or its view
 *   decoration) from navigating, and reports which member was activated.
 * - {@link createMentionDirectory}: the viewer's directory as the lookup that `resolveMention` and
 *   the view decoration take.
 *
 * Authority stays with the host: `members` is what the server already lets the viewer read (for
 * example `listMembers`, whose `email` is admin-only). A mention grants no access and sends no
 * notification; it is text plus an id.
 */
import {
  classifyMentionHref,
  isMentionHref,
  MEMBER_ID,
  mentionTextNode,
  type MentionDirectory,
} from "@rumik/markdown/mentions";
import { closeHistory } from "@tiptap/pm/history";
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
  username?: string;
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
  username?: string;
  /** Context to tell people apart: username, shared teams, email when visible, role. */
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
      detail: [
        row.username === undefined ? undefined : `@${row.username}`,
        row.teams?.join(", "),
        row.email ?? undefined,
        row.role,
      ]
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
      ...(row.username === undefined ? {} : { username: row.username }),
      detail: identical ? [detail, shortId(row.memberId)].filter(Boolean).join(" · ") : detail,
      duplicateName,
    };
  });
}

export const DEFAULT_MENTION_RESULT_LIMIT = 6;

/**
 * Matches by name and username: one that starts with the query, then a word of the name that does,
 * then any substring. An empty query lists the first few, so `@` alone never dumps the directory.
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
    const username = entry.username ?? "";
    const rank =
      name.startsWith(needle) || username.startsWith(needle)
        ? 0
        : name.split(" ").some((word) => word.startsWith(needle))
          ? 1
          : name.includes(needle) || username.includes(needle)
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
 * Replaces `range` (the typed `@query`) with the neutral mention link (`@member`, the member id in
 * the href) and one plain space after it, in a single transaction. The member's name is not stored:
 * `member.name` is accepted so a caller can pass the picked entry, and is ignored by the document.
 *
 * The transaction closes the undo group before it, so it is always its own step, whatever the
 * time since the last keystroke: one undo brings the typed text back and typing on continues
 * outside the link. Returns false in a read-only editor or for an id the link cannot carry.
 */
export function insertMemberMention(
  editor: Editor,
  range: DocRange,
  member: { memberId: string; name?: string },
): boolean {
  if (!editor.isEditable || !MEMBER_ID.test(member.memberId)) return false;
  return editor
    .chain()
    .focus()
    .command(({ tr }) => {
      closeHistory(tr);
      return true;
    })
    .insertContentAt(range, [mentionTextNode(member.memberId), { type: "text", text: " " }])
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
    groupLabels: { people: options.label ?? "People" },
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
      // `name` goes to the host callback only; the document stores the neutral label.
      const member = { memberId: entry.memberId, name: entry.name };
      if (insertMemberMention(editor, range, member)) options.onInserted?.(member);
    },
  });
}

// ── In the editor view ───────────────────────────────────────────────────────────────────────

/** Attribute of the element `MemberMentionView` paints in place of a stored mention. */
export const MENTION_VIEW_ATTRIBUTE = "data-rumik-mention";
/** `available` (a member the viewer may see) or `unavailable` (anything else, all alike). */
export const MENTION_STATE_ATTRIBUTE = "data-mention-state";
/** Present on an `available` view only; an unavailable view never carries an id. */
export const MENTION_MEMBER_ATTRIBUTE = "data-mention-member";

export type MentionActivation = {
  /** Null for a mention the viewer cannot resolve: shown neutrally, nothing to open. */
  memberId: string | null;
};

type EditorView = Editor["view"];

/**
 * DOM handlers for the editor's `editorProps.handleDOMEvents`. A click or middle click on a
 * mention never navigates: its address is reserved and not real, and in a read-only editor the
 * browser would otherwise follow it. This covers the stored link and the element
 * `MemberMentionView` paints over it. `onActivate` hears which member was activated, for a
 * profile card or nothing at all; it learns an id only, never a name, and `null` for a mention
 * the viewer cannot resolve.
 *
 *   useEditor({ editorProps: { handleDOMEvents: createMentionDomHandlers({ onActivate }) } })
 *
 * The body is never rewritten to show a name: add `MemberMentionView` to the extensions.
 */
export function createMentionDomHandlers(
  options: { onActivate?: (target: MentionActivation) => void } = {},
): Record<"click" | "auxclick", (view: EditorView, event: Event) => boolean> {
  const handle = (_view: EditorView, event: Event): boolean => {
    const target = event.target instanceof Element ? event.target : null;
    const painted = target?.closest(`[${MENTION_VIEW_ATTRIBUTE}]`);
    if (painted) {
      event.preventDefault();
      const memberId =
        painted.getAttribute(MENTION_STATE_ATTRIBUTE) === "available"
          ? painted.getAttribute(MENTION_MEMBER_ATTRIBUTE)
          : null;
      options.onActivate?.({ memberId: memberId && MEMBER_ID.test(memberId) ? memberId : null });
      return true;
    }
    const href = target?.closest("a[href]")?.getAttribute("href");
    if (!href || !isMentionHref(href)) return false;
    event.preventDefault();
    const parsed = classifyMentionHref(href);
    options.onActivate?.({ memberId: parsed.kind === "mention" ? parsed.memberId : null });
    return true;
  };
  return { click: handle, auxclick: handle };
}
