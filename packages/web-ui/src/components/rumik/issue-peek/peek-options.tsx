import * as stylex from "@stylexjs/stylex";
import { Avatar } from "../avatar";
import type { ChipOption } from "../chip-picker";
import { PriorityIcon, priorityName, type Priority } from "../priority-icon";
import { StatusGlyph, type StatusCategory } from "../status-glyph";

/*
 * The option lists of the peek's property pickers, shared by the web and the desktop app. They
 * depend only on the row shapes below, never on a Convex or replica type, so each app maps its own
 * rows in. Each list keeps the current value even when the source no longer lists it, so the chip
 * never goes blank.
 */

const styles = stylex.create({
  labelDot: { borderRadius: "50%", flexShrink: 0, height: "6px", width: "6px" },
});

/**
 * The words the peek shows. The web keeps these English; the desktop passes its translations. A
 * caller that translates passes the whole object, so a missing word never shows a blank chip.
 */
export type IssuePeekCopy = {
  title: string;
  status: string;
  priority: string;
  assignee: string;
  labels: string;
  project: string;
  dates: string;
  estimate: string;
  spec: string;
  noLabels: string;
  unassigned: string;
  formerMember: string;
  noProject: string;
  archivedProject: string;
  noEstimate: string;
  /** The Sprint row's name and its empty value; the row exists only when the app passes `sprint`. */
  sprint?: string;
  noSprint?: string;
  /** A sprint the issue names that is no longer listed (archived). */
  archivedSprint?: string;
  /** The action that opens the date fields while no date is set. */
  addDates?: string;
  /** The note after a lease chip: the lease renews while the agent heartbeats. */
  renewsOnHeartbeat?: string;
  /** The button that releases an agent's lease. */
  releaseLease?: string;
};

export const DEFAULT_PEEK_COPY: IssuePeekCopy = {
  title: "Title",
  status: "Status",
  priority: "Priority",
  assignee: "Assignee",
  labels: "Labels",
  project: "Project",
  dates: "Dates",
  estimate: "Estimate",
  spec: "Spec",
  noLabels: "No labels",
  unassigned: "Unassigned",
  formerMember: "Former member",
  noProject: "No project",
  archivedProject: "Archived project",
  noEstimate: "No estimate",
  sprint: "Sprint",
  noSprint: "No sprint",
  archivedSprint: "Archived sprint",
  addDates: "Add dates",
  renewsOnHeartbeat: "renews on heartbeat",
  releaseLease: "Release",
};

export const PEEK_PRIORITIES: readonly Priority[] = [0, 1, 2, 3, 4];
/** The points an estimate offers; an estimate outside it (set by an agent or an import) is kept and shown. */
export const PEEK_ESTIMATES: readonly number[] = [1, 2, 3, 5, 8];

export type PeekStatusRow = { id: string; name: string; category: StatusCategory };
export type PeekMemberRow = { memberId: string; displayName: string; status?: string };
export type PeekLabelRow = { id: string; name: string; color: string };
/** A project row; `color` tints its glyph (the design's per-project colour) when the app has one. */
export type PeekProjectRow = { id: string; name: string; color?: string };

export function peekStatusOptions(statuses: PeekStatusRow[]): ChipOption[] {
  return statuses.map((row) => ({
    value: row.id,
    label: row.name,
    icon: (
      <StatusGlyph
        category={row.category}
        label={row.name}
        specReview={row.name === "Spec Review"}
      />
    ),
  }));
}

export function peekPriorityOptions(): ChipOption[] {
  return PEEK_PRIORITIES.map((value) => ({
    value: String(value),
    label: priorityName(value),
    icon: <PriorityIcon priority={value} />,
  }));
}

/**
 * The assignee choices: Unassigned, then the active members. `current` is the assignee now; a
 * former member who is still the assignee is listed as "Former member" rather than a blank chip.
 */
export function peekAssigneeOptions(
  members: PeekMemberRow[],
  current: string | null,
  copy: Pick<IssuePeekCopy, "unassigned" | "formerMember"> = DEFAULT_PEEK_COPY,
): ChipOption[] {
  const listed = members.filter(
    (member) =>
      member.status === undefined || member.status === "active" || member.memberId === current,
  );
  const stale =
    current == null || members.some((member) => member.memberId === current)
      ? []
      : [{ value: current, label: copy.formerMember, icon: <Avatar name={null} /> }];
  return [
    { value: "", label: copy.unassigned, icon: <Avatar name={null} /> },
    ...listed.map((member) => ({
      value: member.memberId,
      label: member.displayName,
      icon: <Avatar name={member.displayName} />,
    })),
    ...stale,
  ];
}

export function peekLabelOptions(labels: PeekLabelRow[]): ChipOption[] {
  return labels.map((label) => ({
    value: label.id,
    label: label.name,
    icon: (
      <span
        aria-hidden
        style={{ backgroundColor: label.color }}
        {...stylex.props(styles.labelDot)}
      />
    ),
  }));
}

/** The labels the issue carries that the list still has: a removed label is dropped from the value. */
export function peekLabelValue(labelIds: string[], labels: PeekLabelRow[]): string[] {
  return labelIds.filter((id) => labels.some((label) => label.id === id));
}

/**
 * The label ids to save after the picker reports `next`. The picker only knows the labels the list
 * holds, so the ids the issue carries that the list does not (an archived label, a row not yet
 * synced) are kept, not dropped.
 */
export function peekLabelChange(
  labelIds: string[],
  labels: PeekLabelRow[],
  next: string[],
): string[] {
  const listed = new Set(labels.map((label) => label.id));
  const chosen = new Set(next);
  // A label created in the picker is in `next` before the list holds it, so it can be both kept
  // and chosen: keep only the unlisted ids the member did not just choose again.
  return [...labelIds.filter((id) => !listed.has(id) && !chosen.has(id)), ...next];
}

/** The project glyph (the hexagon of the design), tinted by the project's colour when it has one. */
function ProjectGlyph({ color }: { color?: string }) {
  return (
    <svg width={12} height={12} viewBox="0 0 16 16" aria-hidden fill="none">
      <path
        d="M8 1.8 13.5 4.9v6.2L8 14.2 2.5 11.1V4.9z M2.5 4.9 8 8l5.5-3.1 M8 8v6.2"
        stroke={color ?? "currentColor"}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** "No project", the live projects, and an archived project the issue still names. */
export function peekProjectOptions(
  projects: PeekProjectRow[],
  current: string | null,
  copy: Pick<IssuePeekCopy, "noProject" | "archivedProject"> = DEFAULT_PEEK_COPY,
): ChipOption[] {
  return [
    { value: "", label: copy.noProject },
    ...projects.map((row) => ({
      value: row.id,
      label: row.name,
      icon: <ProjectGlyph color={row.color} />,
    })),
    ...(current == null || projects.some((row) => row.id === current)
      ? []
      : [{ value: current, label: copy.archivedProject }]),
  ];
}

/** A sprint row: `open` sprints take issues, the others only show when the issue already sits in one. */
export type PeekSprintRow = { id: string; label: string; open: boolean };

/**
 * "No sprint", the open sprints, and the sprint the issue already names when it is not open any
 * more (closed, so it still reads as itself) or not listed (archived).
 */
export function peekSprintOptions(
  sprints: readonly PeekSprintRow[],
  current: string | null,
  copy: Pick<IssuePeekCopy, "noSprint" | "archivedSprint"> = DEFAULT_PEEK_COPY,
): ChipOption[] {
  const noSprint = copy.noSprint ?? DEFAULT_PEEK_COPY.noSprint ?? "No sprint";
  const archived = copy.archivedSprint ?? DEFAULT_PEEK_COPY.archivedSprint ?? "Archived sprint";
  const kept = current == null ? undefined : sprints.find((row) => row.id === current);
  return [
    { value: "", label: noSprint },
    ...sprints.filter((row) => row.open).map((row) => ({ value: row.id, label: row.label })),
    ...(current == null || kept?.open
      ? []
      : [{ value: current, label: kept === undefined ? archived : kept.label }]),
  ];
}

export function peekEstimateOptions(
  current: number | null,
  copy: Pick<IssuePeekCopy, "noEstimate"> = DEFAULT_PEEK_COPY,
): ChipOption[] {
  return [
    { value: "", label: copy.noEstimate },
    ...[...new Set([...PEEK_ESTIMATES, ...(current == null ? [] : [current])])]
      .sort((a, b) => a - b)
      .map((points) => ({ value: String(points), label: `${points} pt` })),
  ];
}
