import { ArrowRight, Archive, Copy, Trash2 } from "lucide-react";
import { createElement, useRef, type ReactNode } from "react";
import { useUiCopy } from "../../lib/copy/context";
import {
  ISSUE_PROPERTY_COPY,
  issuePropertyEntries,
  type IssueProperties,
  type IssuePropertyCopy,
} from "./issue-property-menu";
import { type MenuEntry, RowContextMenu, RowMenuButton } from "./row-menu";

const ICON = 14;

const icon = (Glyph: typeof Copy): ReactNode =>
  createElement(Glyph, { size: ICON, "aria-hidden": true });

/** A team the issue can move to (never its own). */
export type IssueMoveTarget = { id: string; name: string; key: string };

export type IssueActionsMenuLabels = {
  menu: string;
  archive: string;
  /** Shown under Archive and Delete, so the two are told apart before choosing. */
  archiveHint: string;
  delete: string;
  deleteHint: string;
  moveTo(teamName: string, teamKey: string): string;
  moveToTeam: string;
  copy: string;
  copyLink: string;
  copyId: string;
  copyBranch: string;
};

export type IssueActionsMenuProps = {
  moveTargets: IssueMoveTarget[];
  onArchive(): void;
  onMove(teamId: string): void;
  /** Adds "Copy link" when given. */
  onCopyLink?(): void;
  /** Adds "Copy ID" when given. */
  onCopyId?(): void;
  /** Adds "Copy branch name" when given. */
  onCopyBranch?(): void;
  /** Turns "Copy branch name" off, for an issue that has no number yet. */
  copyBranchDisabled?: boolean;
  /** Turns "Copy ID" off, for an issue that has no number yet. */
  copyIdDisabled?: boolean;
  /**
   * Archive and Move are unavailable. With copy rows the menu still opens (copying changes
   * nothing); without them the whole trigger is disabled.
   */
  disabled?: boolean;
  /** Why Archive and Move to team are unavailable; shown as visible text under them. */
  disabledReason?: string | null;
  /** Adds "Delete issue", last, when given. */
  onDelete?(): void;
  /** Delete has its own condition: unlike Archive and Move it is also queued offline. */
  deleteDisabled?: boolean;
  /** Takes the place of the helper text under Delete while it is off. */
  deleteDisabledReason?: string | null;
  /** Status, Priority, Assignee and Labels, when the menu edits a ticket's properties. */
  properties?: IssueProperties;
  /** Why the property submenus are unavailable, or `null` when they are on. */
  propertiesBlock?: string | null;
  labels?: Partial<IssueActionsMenuLabels>;
  selection?: (() => MenuEntry[]) | undefined;
};

export function useIssueMenuText(labels?: Partial<IssueActionsMenuLabels>): IssueActionsMenuLabels {
  const copy = useUiCopy().issues.actions;
  return { ...copy, moveTo: (name, key) => copy.moveTo({ name, key }), ...labels };
}

export type IssueMenuExtras = {
  propertyCopy?: IssuePropertyCopy;
  /** Label ids the issue had when its menu opened; see docs/features/issues.md */
  labelsBase?: readonly string[];
};

/**
 * The actions of one issue: its properties when the menu offers them, then Copy, Move to team,
 * Archive and Delete. Single choice rows are built by `issue-property-menu.tsx`; the peek's own menu
 * leaves out the properties because the peek already shows them.
 */
export function issueMenuEntries(
  {
    moveTargets,
    onArchive,
    onMove,
    onCopyLink,
    onCopyId,
    onCopyBranch,
    copyBranchDisabled = false,
    copyIdDisabled = false,
    disabled = false,
    disabledReason = null,
    onDelete,
    deleteDisabled = false,
    deleteDisabledReason = null,
    properties,
    propertiesBlock = null,
  }: IssueActionsMenuProps,
  text: IssueActionsMenuLabels,
  extras: IssueMenuExtras = {},
): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (properties !== undefined && Object.keys(properties).length > 0) {
    const labels =
      properties.labels === undefined || extras.labelsBase === undefined
        ? properties.labels
        : {
            ...properties.labels,
            onChange: (next: string[]) => properties.labels!.onChange(next, extras.labelsBase),
          };
    const propertyEntries = issuePropertyEntries(
      { ...properties, ...(labels === undefined ? {} : { labels }) },
      extras.propertyCopy ?? ISSUE_PROPERTY_COPY,
      propertiesBlock,
    );
    if (propertyEntries.length > 0) {
      entries.push(...propertyEntries);
      entries.push({ kind: "separator", id: "after-properties" });
    }
  }

  const copyEntries: MenuEntry[] = [];
  if (onCopyLink !== undefined) {
    copyEntries.push({
      kind: "item",
      id: "copy-link",
      label: text.copyLink,
      icon: icon(Copy),
      onSelect: onCopyLink,
    });
  }
  if (onCopyId !== undefined) {
    copyEntries.push({
      kind: "item",
      id: "copy-id",
      label: text.copyId,
      icon: icon(Copy),
      disabled: copyIdDisabled,
      onSelect: onCopyId,
    });
  }
  if (onCopyBranch !== undefined) {
    copyEntries.push({
      kind: "item",
      id: "copy-branch",
      label: text.copyBranch,
      icon: icon(Copy),
      disabled: copyBranchDisabled,
      onSelect: onCopyBranch,
    });
  }
  if (copyEntries.length > 0) {
    entries.push({
      kind: "submenu",
      id: "copy",
      label: text.copy,
      icon: icon(Copy),
      entries: copyEntries,
    });
  }

  if (moveTargets.length > 0) {
    entries.push({
      kind: "submenu",
      id: "move-to-team",
      label: text.moveToTeam,
      icon: icon(ArrowRight),
      disabled,
      hint: disabled ? (disabledReason ?? undefined) : undefined,
      entries: moveTargets.map((team) => ({
        kind: "item",
        id: `move-${team.id}`,
        label: text.moveTo(team.name, team.key),
        icon: icon(ArrowRight),
        onSelect: () => onMove(team.id),
      })),
    });
  }

  if (entries.length > 0) entries.push({ kind: "separator", id: "before-archive" });
  // Show the reason as text, not as a `title`: docs/features/issues.md (Archive and move).
  entries.push({
    kind: "item",
    id: "archive",
    label: text.archive,
    icon: icon(Archive),
    hint: disabled ? (disabledReason ?? undefined) : undefined,
    trailing: disabled ? undefined : text.archiveHint,
    disabled,
    onSelect: onArchive,
  });
  if (onDelete !== undefined) {
    entries.push({ kind: "separator", id: "before-delete" });
    entries.push({
      kind: "item",
      id: "delete",
      label: text.delete,
      icon: icon(Trash2),
      hint: deleteDisabled ? (deleteDisabledReason ?? undefined) : undefined,
      trailing: deleteDisabled ? undefined : text.deleteHint,
      disabled: deleteDisabled,
      destructive: true,
      onSelect: onDelete,
    });
  }
  return entries;
}

export function IssueActionsMenu(props: IssueActionsMenuProps) {
  const text = useIssueMenuText(props.labels);
  const { onCopyLink, onCopyId, onCopyBranch, onDelete } = props;
  const hasCopy = onCopyLink !== undefined || onCopyId !== undefined || onCopyBranch !== undefined;
  const canDelete = onDelete !== undefined && !(props.deleteDisabled ?? false);
  const off = (props.disabled ?? false) && !hasCopy && !canDelete;
  return (
    <RowMenuButton
      label={text.menu}
      title={off ? (props.disabledReason ?? undefined) : undefined}
      disabled={off}
      entries={() => issueMenuEntries(props, text)}
    />
  );
}

// See docs/features/issues.md
export function IssueContextMenu({
  actions,
  children,
}: {
  actions: () => IssueActionsMenuProps;
  children: ReactNode;
}) {
  const text = useIssueMenuText();
  const propertyCopy = useUiCopy().issues.peek;
  const labelsBase = useRef<readonly string[] | undefined>(undefined);
  return (
    <RowContextMenu
      label={text.menu}
      onOpenChange={(open) => {
        labelsBase.current = open ? actions().properties?.labels?.value : undefined;
      }}
      entries={() => {
        const props = actions();
        return (
          props.selection?.() ??
          issueMenuEntries(
            props,
            { ...text, ...props.labels },
            { propertyCopy, labelsBase: labelsBase.current },
          )
        );
      }}
    >
      {children}
    </RowContextMenu>
  );
}
