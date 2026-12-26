/**
 * The Docs writing surface both apps mount: `DescriptionEditorView` as a page, with everything a
 * Docs screen hands it in one place, so the web and the desktop cannot drift apart.
 *
 *   const menus = useDocsEditorMenus({ docId, members, docs, onTagFilter });
 *   <DocsPageEditor
 *     ref={handleRef}                 // the editor's handle (`flush()`, `isDirty()`, ...)
 *     menus={menus}                   // `#` / `@` / Web link menus, and what a click on `#tag` does
 *     members={members}               // the replica's member rows: names painted on `@member` links
 *     blockMovePlanner={planner}      // the solo-only block move gate; absent means no moves
 *     {...links.viewProps}
 *     ... />
 *
 * This component decides nothing about safety. It adds the page defaults (no heading, `Doc body`,
 * the `doc` noun) and forwards three things the view needs from its host:
 *
 * - `onTagClick`: the host's tag filter (`menus.onTagClick`).
 * - `mentionDirectory`: only the members the replica lets this viewer see, from the same rows the
 *   `@` menu lists. A member the replica does not hold, or one removed, stays an unavailable
 *   mention and never shows a name. While the rows load the directory is empty, not open.
 * - `blockMovePlanner`: injected, so web-ui never imports sync-react. The host's planner reads its
 *   gate at gesture time and fails closed; without one the view moves nothing.
 */
import type { BodySize } from "@rumik/domain/docs";
import type { MentionDirectory } from "@rumik/markdown/mentions";
import { forwardRef, useCallback, useMemo, useState } from "react";
import {
  DescriptionEditorView,
  type DescriptionEditorHandle,
  type DescriptionEditorViewProps,
} from "../description-editor-view";
import type { BlockMovePlanner } from "./block-move-port";
import type { DocSplitControl } from "./doc-edit-mode-menu";
import { DocSizeNotice } from "./doc-size-notice";
import { createMentionDirectory } from "./editor-member-mentions";
import type { TagClick } from "./editor-tag-decorations";
import {
  memberDirectoryOf,
  type DocsEditorMenusHost,
  type ReplicaMemberRow,
} from "./use-docs-editor-menus";
import { useUiCopy } from "../../../lib/copy/context";

/**
 * What the Docs page passes to `DescriptionEditorView` beyond its page defaults. The names are the
 * view's own props: a spread of this object is the whole contract.
 */
export type DocsEditorCoordinatedProps = {
  /** Called with the clicked tag (`launch` for `#launch`); the click's range is optional. */
  onTagClick: (tag: string, click?: TagClick) => void;
  mentionDirectory: MentionDirectory;
  blockMovePlanner?: BlockMovePlanner;
};

export type DocsPageEditorProps = Omit<
  DescriptionEditorViewProps,
  "presentation" | "heading" | "editorMenus" | "editorHandleRef" | "sizeLimit"
> & {
  /** `useDocsEditorMenus(...)`: the menus and the tag click handler. */
  menus: Pick<DocsEditorMenusHost, "editorMenus" | "onTagClick">;
  /** `useReplicaRows("members")`: undefined while the replica loads. */
  members: readonly ReplicaMemberRow[] | undefined;
  /** The solo-only move planner of the host. Absent: block moves are off. */
  blockMovePlanner?: BlockMovePlanner;
  serverOversized?: boolean;
  /** "Split into documents", offered with the size warning. */
  split?: DocSplitControl;
};

export const DocsPageEditor = forwardRef<DescriptionEditorHandle, DocsPageEditorProps>(
  function DocsPageEditor(
    {
      menus,
      members,
      blockMovePlanner,
      serverOversized = false,
      split,
      ariaLabel: ariaLabelProp,
      noun = "doc",
      ...view
    },
    ref,
  ) {
    const words = useUiCopy().editor.description;
    const ariaLabel = ariaLabelProp ?? words.docBody;
    const [size, setSize] = useState<BodySize | null>(null);
    const [refused, setRefused] = useState(false);

    const mentionDirectory = useMemo(
      () => createMentionDirectory(memberDirectoryOf(members ?? [])),
      [members],
    );
    // `menus.onTagClick` is stable; so is this, whichever shape of call the view makes.
    const hostTagClick = menus.onTagClick;
    const onTagClick = useCallback(
      (tag: string, click?: TagClick) => hostTagClick(tag, click ?? { tag, from: -1, to: -1 }),
      [hostTagClick],
    );
    const sizeLimit = useMemo(
      () => ({
        onSizeChange: setSize,
        onGrowthRefused: () => setRefused(true),
        onAcceptedChange: () => setRefused(false),
      }),
      [],
    );
    const coordinated: DocsEditorCoordinatedProps = {
      onTagClick,
      mentionDirectory,
      ...(blockMovePlanner === undefined ? {} : { blockMovePlanner }),
    };
    return (
      <>
        {view.readOnly === true ? null : (
          <DocSizeNotice
            size={size}
            serverOversized={serverOversized}
            refused={refused}
            onDismissRefusal={() => setRefused(false)}
            {...(split === undefined ? {} : { split })}
          />
        )}
        <DescriptionEditorView
          {...view}
          heading={null}
          presentation="page"
          ariaLabel={ariaLabel}
          noun={noun}
          editorMenus={menus.editorMenus}
          editorHandleRef={ref}
          sizeLimit={sizeLimit}
          {...coordinated}
        />
      </>
    );
  },
);
