/**
 * The host side of the Docs editor menus beyond `/` (AC7, AC8): `#` tags, `@` people and the
 * `/` Web link action, as one `editorMenus` object both Docs screens hand to the editor view.
 *
 *   const menus = useDocsEditorMenus({ docId, members, docs, onTagFilter });
 *   <DescriptionEditorView editorMenus={menus.editorMenus} … />
 *   {menus.dialog}                                         // the Web link dialog, once
 *   setTagClickHandler(editor, menus.onTagClick)           // the view's hookup of tag clicks
 *
 * What it supplies, and only that:
 * - People: beside the documents on `@` (`composeMentions`), or alone when the view has no document
 *   port. The members the replica holds (`useReplicaRows("members")`), which never carries an
 *   email or a user id, and only the active ones. A mention grants nothing and notifies nobody.
 * - Tags: the manual tags of the docs the viewer can read (the replica's warm scopes), the saved
 *   `#tags` of those docs (`inlineTags`, which the server projects from each saved body and the
 *   replica carries, so an unopened doc counts) and the live `#tags` of the open doc. Bodies are
 *   never read here. Archived docs never count, and neither does a doc outside the warm scopes.
 * - Web link: the existing `/link` dialog, labeled "Web link" so it reads apart from "Link to
 *   document". Pick the action's address through `parseExternalUrl`, never the document links.
 *
 * `members` and `docs` are read when a menu opens or the writer types, not when the object is
 * created, so the editor options stay stable while the replica changes under them.
 */
import { useCallback, useMemo, useRef, type ReactNode } from "react";
import type { DescriptionEditorMenus } from "../description-editor-view";
import { filterDocsByTag, type TagDocRow } from "./doc-tags";
import type { EditorCommandLabels } from "./editor-commands";
import { createMemberMentionProvider, type MemberDirectoryRow } from "./editor-member-mentions";
import type { TagClickHandler } from "./editor-tag-decorations";
import { composeSuggestionProviders } from "./editor-suggestion-compose";
import { createTagMenu } from "./editor-tag-menu";
import { defaultTriggers } from "./editor-triggers";
import type { SuggestionProvider } from "./editor-suggestions";
import type { UrlLinkMessages } from "./editor-url-link";
import { useEditorUrlLink } from "./use-editor-url-link";
import { useUiCopy } from "../../../lib/copy/context";
import { EDITOR_COPY } from "../../../lib/copy/editor";
import { tagMenuLabelsFrom, type EditorCopy } from "./editor-copy";

/** A row of the replica `members` table (`useReplicaRows("members")`). */
export type ReplicaMemberRow = { id: string; data: Record<string, unknown> };

const MEMBER_STATUSES = new Set(["active", "suspended", "removed"]);

/**
 * The replica's member rows as the picker's directory. A row with no name or an unknown status is
 * left out, and nothing the replica does not carry (an email) is invented. When `teamsByMember` is
 * supplied, team names are attached so people with the same display name stay easy to tell apart.
 */
export function memberDirectoryOf(
  rows: readonly ReplicaMemberRow[],
  teamsByMember?: ReadonlyMap<string, readonly string[]>,
): MemberDirectoryRow[] {
  const directory: MemberDirectoryRow[] = [];
  for (const row of rows) {
    const { displayName, username, status, role } = row.data;
    if (typeof displayName !== "string" || typeof status !== "string") continue;
    if (!MEMBER_STATUSES.has(status)) continue;
    const teams = teamsByMember?.get(row.id);
    directory.push({
      memberId: row.id,
      displayName,
      ...(typeof username === "string" ? { username } : {}),
      status: status as MemberDirectoryRow["status"],
      ...(typeof role === "string" ? { role } : {}),
      ...(teams !== undefined && teams.length > 0 ? { teams: [...teams] } : {}),
    });
  }
  return directory;
}

/** The docs a viewer may draw tags from: those in the scopes the screen shows. */
export function docsInScopes<T extends { scopeKey: string }>(
  docs: readonly T[],
  sections: readonly { scopeKey: string }[],
): T[] {
  const scopes = new Set(sections.map((section) => section.scopeKey));
  return docs.filter((doc) => scopes.has(doc.scopeKey));
}

/** What a click on `#tag` asks the screen to show: the tag, and the doc it was clicked in. */
export type TagFilter = { tag: string; docId: string };

/**
 * The ids of the readable docs a tag filter matches: manual tags of any readable doc, and the
 * clicked doc itself, whose text holds the tag. Case-insensitive, archived docs excluded.
 */
export function tagFilterDocIds(docs: readonly TagDocRow[], filter: TagFilter): Set<string> {
  const rows = filterDocsByTag(
    { docs, current: { docId: filter.docId, inlineTags: [filter.tag] } },
    filter.tag,
  );
  return new Set(rows.map((row) => row.id));
}

/** The label of a filter chip: `#launch`, in the spelling that was clicked. */
export function tagFilterLabel(filter: TagFilter): string {
  return `#${filter.tag.replace(/^#+/u, "")}`;
}

/** `/link` is a web address here; `/` Link to document keeps its name. */
export const webLinkLabelsFrom = (copy: EditorCopy = EDITOR_COPY): EditorCommandLabels => ({
  link: {
    ...copy.webLink,
    aliases: ["url", "href", "hyperlink", "http", "https", "website", "external"],
  },
});
export const WEB_LINK_LABELS: EditorCommandLabels = webLinkLabelsFrom();

export type UseDocsEditorMenusOptions = {
  /** The doc being edited. */
  docId: string;
  /** `useReplicaRows("members")`: undefined while the replica loads. */
  members: readonly ReplicaMemberRow[] | undefined;
  /** Optional map of memberId -> team names for disambiguating duplicate member names. */
  teamsByMember?: ReadonlyMap<string, readonly string[]>;
  /** The readable docs (see {@link docsInScopes}): undefined while the replica loads. */
  docs: readonly TagDocRow[] | undefined;
  /** A writer clicked a tag: show the docs that carry it. */
  onTagFilter(filter: TagFilter): void;
  /** Localized copy of the Web link dialog. */
  urlLinkMessages?: Partial<UrlLinkMessages>;
};

export type DocsEditorMenusHost = {
  /** Pass a stable object to `DescriptionEditorView.editorMenus`. */
  editorMenus: DescriptionEditorMenus;
  /** Render once, next to the editor: the Web link dialog. */
  dialog: ReactNode;
  /** The tag click handler, stable between renders: `setTagClickHandler(editor, onTagClick)`. */
  onTagClick: TagClickHandler;
  /** The People provider alone, for a view that composes it with the documents provider. */
  people: SuggestionProvider;
};

export function useDocsEditorMenus(options: UseDocsEditorMenusOptions): DocsEditorMenusHost {
  const latest = useRef(options);
  latest.current = options;
  const urlLink = useEditorUrlLink(
    options.urlLinkMessages === undefined ? {} : { messages: options.urlLinkMessages },
  );

  // The directory is rebuilt only when the replica hands over a new rows or teams array.
  const directory = useRef<{
    source: readonly ReplicaMemberRow[] | undefined;
    teams: ReadonlyMap<string, readonly string[]> | undefined;
    rows: MemberDirectoryRow[];
  }>({ source: undefined, teams: undefined, rows: [] });
  const copy = useUiCopy().editor;
  const tags = useMemo(
    () =>
      createTagMenu({
        labels: tagMenuLabelsFrom(copy),
        getSources: () => ({
          docs: latest.current.docs ?? [],
          current: { docId: latest.current.docId, inlineTags: [] },
        }),
      }),
    [copy],
  );
  const people = useMemo(
    () =>
      createMemberMentionProvider({
        label: copy.menu.people,
        getMembers: () => {
          const source = latest.current.members;
          const teams = latest.current.teamsByMember;
          if (directory.current.source !== source || directory.current.teams !== teams) {
            directory.current = { source, teams, rows: memberDirectoryOf(source ?? [], teams) };
          }
          return directory.current.rows;
        },
      }),
    [copy],
  );
  const onTagClick = useCallback<TagClickHandler>((tag) => {
    latest.current.onTagFilter({ tag, docId: latest.current.docId });
  }, []);

  // With a document port the view lists documents on `@`; this puts People beside them (Documents
  // first, then People). Without one, `providers` serves People alone.
  const composeMentions = useCallback(
    (documents: SuggestionProvider) =>
      composeSuggestionProviders([documents, people], {
        triggers: ["mention"],
        label: copy.menu.mentions,
      }),
    [people, copy],
  );
  const urlLinkAction = urlLink.action;
  const openUrlLink = urlLink.openSelection;
  const editorMenus = useMemo<DescriptionEditorMenus>(
    () => ({
      triggers: [
        ...tags.triggers,
        ...defaultTriggers().filter((trigger) => trigger.id === "mention"),
      ],
      providers: [...tags.providers, people],
      commandActions: { link: urlLinkAction },
      commandLabels: webLinkLabelsFrom(copy),
      composeMentions,
      openUrlLink,
    }),
    [copy, tags, people, urlLinkAction, composeMentions, openUrlLink],
  );
  return { editorMenus, dialog: urlLink.dialog, onTagClick, people };
}
