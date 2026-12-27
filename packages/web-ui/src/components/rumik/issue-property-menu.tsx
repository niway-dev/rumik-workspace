import { addDays, calendarDropPatch } from "@rumik/domain/views";
import {
  CalendarDays,
  CircleDashed,
  Gauge,
  IterationCw,
  Package,
  Tag,
  User,
  X,
} from "lucide-react";
import { createElement, type ReactNode } from "react";
import { ISSUES_COPY } from "../../lib/copy/issues";
import { parseIsoDay } from "../../lib/date-iso";
import { shortcutCrossOsLabel, type ShortcutRef } from "../../lib/shortcuts";
import type { IssuePeekCopy } from "./issue-peek/peek-options";
import type {
  MenuCheckOption,
  MenuChecksEntry,
  MenuChoiceEntry,
  MenuChoiceOption,
  MenuEntry,
} from "./row-menu";

const ICON = 14;

const icon = (Glyph: typeof Tag): ReactNode =>
  createElement(Glyph, { size: ICON, "aria-hidden": true });

export type IssuePropertyOption = {
  value: string;
  label: string;
  icon?: ReactNode;
  state?: "on" | "off" | "mixed";
  disabled?: boolean;
  hint?: string;
  trailing?: string;
};

export type IssuePropertyChoice = {
  options: readonly IssuePropertyOption[];
  value: string | null;
  onChange(value: string): void;
  extra?: MenuEntry[];
  movesFocus?: boolean;
  block?: string | null;
};

export type IssuePropertyChecks = {
  options: readonly IssuePropertyOption[];
  value: readonly string[];
  onChange(value: string, checked: boolean, next: string[], baseLabelIds?: readonly string[]): void;
  block?: string | null;
};

export type IssueDueDatePatch = { dueDate: string | null; startDate?: string };

/**
 * The patch that moves the due date (and the start date behind it) to a picked day, or `null`
 * when the issue already has those dates: picking the same day must not write.
 */
export function dueDatePatch(
  dates: { dueDate: string | null; startDate: string | null },
  day: string,
): IssueDueDatePatch | null {
  const patch = calendarDropPatch(dates, day);
  if (
    patch.dueDate === dates.dueDate &&
    (patch.startDate === undefined || patch.startDate === dates.startDate)
  ) {
    return null;
  }
  return patch;
}

export type IssueDueDateChoice = {
  dueDate: string | null;
  startDate: string | null;
  /** The viewer's local day as `YYYY-MM-DD`, as the date picker reads it. */
  today: string;
  /** The app's date locale (`useUiLocale`), when it is not English. */
  locale?: string;
  onChange(patch: IssueDueDatePatch): void;
  onPickDate(): void;
  block?: string | null;
};

export type IssuePropertyKey = "status" | "priority" | "assignee";

export const ISSUE_PROPERTY_SHORTCUTS = {
  status: "setStatus",
  priority: "setPriority",
  assignee: "setAssignee",
} as const satisfies Record<IssuePropertyKey, ShortcutRef>;

function propertyShortcut(key: IssuePropertyKey): string | undefined {
  return shortcutCrossOsLabel(ISSUE_PROPERTY_SHORTCUTS[key], "web") ?? undefined;
}

function withShortcut(entry: MenuChoiceEntry, key: IssuePropertyKey): MenuChoiceEntry {
  const shortcut = propertyShortcut(key);
  return shortcut === undefined ? entry : { ...entry, shortcut };
}

export type IssueProperties = {
  status?: IssuePropertyChoice;
  priority?: IssuePropertyChoice;
  assignee?: IssuePropertyChoice;
  labels?: IssuePropertyChecks;
  project?: IssuePropertyChoice;
  sprint?: IssuePropertyChoice;
  dueDate?: IssueDueDateChoice;
};

export type IssuePropertyCopy = Pick<
  IssuePeekCopy,
  "status" | "priority" | "assignee" | "labels" | "project"
> &
  Required<Pick<IssuePeekCopy, "sprint">>;

export type IssueDueDateCopy = Pick<
  typeof ISSUES_COPY.dates,
  "dueDate" | "today" | "tomorrow" | "nextWeek" | "pickDate" | "removeDueDate"
>;

export const ISSUE_PROPERTY_COPY: IssuePropertyCopy = ISSUES_COPY.peek;
export const ISSUE_DUE_DATE_COPY: IssueDueDateCopy = ISSUES_COPY.dates;

const DUE_PRESETS = [
  { id: "due-today", days: 0, label: "today" },
  { id: "due-tomorrow", days: 1, label: "tomorrow" },
  { id: "due-next-week", days: 7, label: "nextWeek" },
] as const;

function choiceOptions(options: readonly IssuePropertyOption[]): MenuChoiceOption[] {
  return options.map((option) => ({
    value: option.value,
    label: option.label,
    ...(option.icon === undefined ? {} : { icon: option.icon }),
    ...(option.disabled === undefined ? {} : { disabled: option.disabled }),
    ...(option.hint === undefined ? {} : { hint: option.hint }),
    ...(option.trailing === undefined ? {} : { trailing: option.trailing }),
  }));
}

function currentIcon(
  options: readonly IssuePropertyOption[],
  value: string | null,
  fallback: ReactNode,
): ReactNode {
  if (value === null) return fallback;
  return options.find((option) => option.value === value)?.icon ?? fallback;
}

function resolveBlock(block: string | null, own: string | null | undefined): string | null {
  return block ?? own ?? null;
}

function choiceEntry(
  id: string,
  label: string,
  entryIcon: ReactNode,
  spec: IssuePropertyChoice,
  block: string | null,
): MenuChoiceEntry {
  return {
    kind: "choice",
    id,
    label,
    icon: entryIcon,
    ...(block === null ? {} : { disabled: true, hint: block }),
    ...(spec.movesFocus === undefined ? {} : { movesFocus: spec.movesFocus }),
    value: spec.value,
    options: choiceOptions(spec.options),
    ...(spec.extra === undefined ? {} : { extra: spec.extra }),
    onPick: spec.onChange,
  };
}

export function statusEntry(
  spec: IssuePropertyChoice,
  copy: IssuePropertyCopy = ISSUE_PROPERTY_COPY,
  block: string | null = null,
): MenuChoiceEntry {
  return withShortcut(
    choiceEntry(
      "status",
      copy.status,
      currentIcon(spec.options, spec.value, icon(CircleDashed)),
      spec,
      resolveBlock(block, spec.block),
    ),
    "status",
  );
}

export function priorityEntry(
  spec: IssuePropertyChoice,
  copy: IssuePropertyCopy = ISSUE_PROPERTY_COPY,
  block: string | null = null,
): MenuChoiceEntry {
  return withShortcut(
    choiceEntry(
      "priority",
      copy.priority,
      currentIcon(spec.options, spec.value, icon(Gauge)),
      spec,
      resolveBlock(block, spec.block),
    ),
    "priority",
  );
}

export function assigneeEntry(
  spec: IssuePropertyChoice,
  copy: IssuePropertyCopy = ISSUE_PROPERTY_COPY,
  block: string | null = null,
): MenuChoiceEntry {
  return withShortcut(
    choiceEntry("assignee", copy.assignee, icon(User), spec, resolveBlock(block, spec.block)),
    "assignee",
  );
}

export function issuePropertyEntry(
  properties: IssueProperties,
  key: IssuePropertyKey,
  copy: IssuePropertyCopy = ISSUE_PROPERTY_COPY,
  block: string | null = null,
): MenuChoiceEntry | null {
  const spec = properties[key];
  if (spec === undefined) return null;
  if (key === "status") return statusEntry(spec, copy, block);
  if (key === "priority") return priorityEntry(spec, copy, block);
  return assigneeEntry(spec, copy, block);
}

export function labelsEntry(
  spec: IssuePropertyChecks,
  copy: IssuePropertyCopy = ISSUE_PROPERTY_COPY,
  block: string | null = null,
): MenuChecksEntry {
  const own = resolveBlock(block, spec.block);
  const options: MenuCheckOption[] = spec.options.map((option) => ({
    value: option.value,
    label: option.label,
    ...(option.icon === undefined ? {} : { icon: option.icon }),
    state: option.state ?? (spec.value.includes(option.value) ? "on" : "off"),
    ...(option.disabled === undefined ? {} : { disabled: option.disabled }),
    ...(option.hint === undefined ? {} : { hint: option.hint }),
    ...(option.trailing === undefined ? {} : { trailing: option.trailing }),
  }));
  return {
    kind: "checks",
    id: "labels",
    label: copy.labels,
    icon: icon(Tag),
    ...(own === null ? {} : { disabled: true, hint: own }),
    options,
    onToggle: (value, checked, next) => spec.onChange(value, checked, next),
  };
}

function noneIconOptions(options: readonly IssuePropertyOption[]): IssuePropertyOption[] {
  return options.map((option) =>
    option.value === "" && option.icon === undefined ? { ...option, icon: icon(X) } : option,
  );
}

export function projectEntry(
  spec: IssuePropertyChoice,
  copy: IssuePropertyCopy = ISSUE_PROPERTY_COPY,
  block: string | null = null,
): MenuChoiceEntry {
  return choiceEntry(
    "project",
    copy.project,
    icon(Package),
    { ...spec, options: noneIconOptions(spec.options) },
    resolveBlock(block, spec.block),
  );
}

export function sprintEntry(
  spec: IssuePropertyChoice,
  copy: IssuePropertyCopy = ISSUE_PROPERTY_COPY,
  block: string | null = null,
): MenuChoiceEntry {
  const options = noneIconOptions(spec.options).map((option) =>
    option.value === "" || option.icon !== undefined
      ? option
      : { ...option, icon: icon(CircleDashed) },
  );
  return choiceEntry(
    "sprint",
    copy.sprint,
    icon(IterationCw),
    { ...spec, options },
    resolveBlock(block, spec.block),
  );
}

export function dueDateEntry(
  spec: IssueDueDateChoice,
  copy: IssueDueDateCopy = ISSUE_DUE_DATE_COPY,
  block: string | null = null,
): MenuEntry {
  const own = resolveBlock(block, spec.block);
  const trailingOf = (day: string): string | undefined => {
    const date = parseIsoDay(day);
    if (date === null) return undefined;
    const format = new Intl.DateTimeFormat(spec.locale, {
      weekday: "short",
      day: "numeric",
    });
    const parts = format.formatToParts(date);
    const weekday = parts.find((part) => part.type === "weekday")?.value;
    const dayOfMonth = parts.find((part) => part.type === "day")?.value;
    return weekday !== undefined && dayOfMonth !== undefined
      ? `${weekday} ${dayOfMonth}`
      : format.format(date);
  };
  const applyDay = (day: string) => {
    const patch = dueDatePatch({ dueDate: spec.dueDate, startDate: spec.startDate }, day);
    if (patch === null) return;
    spec.onChange(patch);
  };
  const entries: MenuEntry[] = DUE_PRESETS.map((preset) => {
    const day = addDays(spec.today, preset.days);
    const trailing = trailingOf(day);
    return {
      kind: "item",
      id: preset.id,
      label: copy[preset.label],
      icon: icon(CalendarDays),
      ...(trailing === undefined ? {} : { trailing }),
      onSelect: () => applyDay(day),
    };
  });
  entries.push({ kind: "separator", id: "due-separator" });
  entries.push({
    kind: "item",
    id: "pick-date",
    label: copy.pickDate,
    icon: icon(CalendarDays),
    movesFocus: true,
    onSelect: spec.onPickDate,
  });
  entries.push({
    kind: "item",
    id: "remove-due-date",
    label: copy.removeDueDate,
    icon: icon(X),
    disabled: spec.dueDate === null,
    onSelect: () => spec.onChange({ dueDate: null }),
  });
  return {
    kind: "submenu",
    id: "due-date",
    label: copy.dueDate,
    icon: icon(CalendarDays),
    ...(own === null ? {} : { disabled: true, hint: own }),
    entries,
  };
}

export function issuePropertyEntries(
  properties: IssueProperties,
  copy: IssuePropertyCopy = ISSUE_PROPERTY_COPY,
  block: string | null = null,
  dueCopy: IssueDueDateCopy = ISSUE_DUE_DATE_COPY,
): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (properties.status !== undefined) entries.push(statusEntry(properties.status, copy, block));
  if (properties.priority !== undefined) {
    entries.push(priorityEntry(properties.priority, copy, block));
  }
  if (properties.assignee !== undefined) {
    entries.push(assigneeEntry(properties.assignee, copy, block));
  }
  if (properties.labels !== undefined) entries.push(labelsEntry(properties.labels, copy, block));
  if (properties.project !== undefined) {
    entries.push(projectEntry(properties.project, copy, block));
  }
  if (properties.sprint !== undefined) {
    entries.push(sprintEntry(properties.sprint, copy, block));
  }
  if (properties.dueDate !== undefined) {
    entries.push(dueDateEntry(properties.dueDate, dueCopy, block));
  }
  return entries;
}
