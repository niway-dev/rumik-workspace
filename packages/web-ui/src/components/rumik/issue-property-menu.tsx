import { CircleDashed, Gauge, Tag, User } from "lucide-react";
import { createElement, type ReactNode } from "react";
import { ISSUES_COPY } from "../../lib/copy/issues";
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

export type IssueProperties = {
  status?: IssuePropertyChoice;
  priority?: IssuePropertyChoice;
  assignee?: IssuePropertyChoice;
  labels?: IssuePropertyChecks;
};

export type IssuePropertyCopy = Pick<IssuePeekCopy, "status" | "priority" | "assignee" | "labels">;

export const ISSUE_PROPERTY_COPY: IssuePropertyCopy = ISSUES_COPY.peek;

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
  return choiceEntry(
    "status",
    copy.status,
    currentIcon(spec.options, spec.value, icon(CircleDashed)),
    spec,
    resolveBlock(block, spec.block),
  );
}

export function priorityEntry(
  spec: IssuePropertyChoice,
  copy: IssuePropertyCopy = ISSUE_PROPERTY_COPY,
  block: string | null = null,
): MenuChoiceEntry {
  return choiceEntry(
    "priority",
    copy.priority,
    currentIcon(spec.options, spec.value, icon(Gauge)),
    spec,
    resolveBlock(block, spec.block),
  );
}

export function assigneeEntry(
  spec: IssuePropertyChoice,
  copy: IssuePropertyCopy = ISSUE_PROPERTY_COPY,
  block: string | null = null,
): MenuChoiceEntry {
  return choiceEntry("assignee", copy.assignee, icon(User), spec, resolveBlock(block, spec.block));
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

export function issuePropertyEntries(
  properties: IssueProperties,
  copy: IssuePropertyCopy = ISSUE_PROPERTY_COPY,
  block: string | null = null,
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
  return entries;
}
