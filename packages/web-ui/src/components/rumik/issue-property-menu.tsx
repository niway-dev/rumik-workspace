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
  /** Labels only: defaults to on when `value` names the option. */
  state?: "on" | "off" | "mixed";
  disabled?: boolean;
  hint?: string;
  trailing?: string;
};

export type IssuePropertyChoice = {
  options: readonly IssuePropertyOption[];
  /** `null` means mixed: no option is marked. */
  value: string | null;
  onChange(value: string): void;
  /** Rows under the choices, such as a board card's slot moves. */
  extra?: MenuEntry[];
};

export type IssuePropertyChecks = {
  options: readonly IssuePropertyOption[];
  value: readonly string[];
  /** The accumulated checked ids; `baseLabelIds` is captured when the menu opens. */
  onChange(next: string[], baseLabelIds?: readonly string[]): void;
  /** Bulk: the label just toggled, not the whole set. */
  onToggle?(value: string, checked: boolean, next: string[]): void;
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

function choiceEntry(
  id: string,
  label: string,
  entryIcon: ReactNode,
  spec: IssuePropertyChoice,
  disabled: boolean,
  hint: string | undefined,
): MenuChoiceEntry {
  return {
    kind: "choice",
    id,
    label,
    icon: entryIcon,
    ...(disabled ? { disabled: true } : {}),
    ...(hint === undefined ? {} : { hint }),
    value: spec.value,
    options: choiceOptions(spec.options),
    ...(spec.extra === undefined ? {} : { extra: spec.extra }),
    onPick: spec.onChange,
  };
}

function checksEntry(
  label: string,
  entryIcon: ReactNode,
  spec: IssuePropertyChecks,
  disabled: boolean,
  hint: string | undefined,
): MenuChecksEntry {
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
    label,
    icon: entryIcon,
    ...(disabled ? { disabled: true } : {}),
    ...(hint === undefined ? {} : { hint }),
    options,
    onToggle: (value, checked, next) => {
      if (spec.onToggle !== undefined) spec.onToggle(value, checked, next);
      else spec.onChange(next);
    },
  };
}

/** The Status, Priority, Assignee and Labels submenus of an issue menu or bulk menu. */
export function issuePropertyEntries(
  properties: IssueProperties,
  copy: IssuePropertyCopy = ISSUE_PROPERTY_COPY,
  block: string | null = null,
): MenuEntry[] {
  const disabled = block !== null;
  const hint = block ?? undefined;
  const entries: MenuEntry[] = [];
  if (properties.status !== undefined) {
    const spec = properties.status;
    entries.push(
      choiceEntry(
        "status",
        copy.status,
        currentIcon(spec.options, spec.value, icon(CircleDashed)),
        spec,
        disabled,
        hint,
      ),
    );
  }
  if (properties.priority !== undefined) {
    const spec = properties.priority;
    entries.push(
      choiceEntry(
        "priority",
        copy.priority,
        currentIcon(spec.options, spec.value, icon(Gauge)),
        spec,
        disabled,
        hint,
      ),
    );
  }
  if (properties.assignee !== undefined) {
    const spec = properties.assignee;
    entries.push(choiceEntry("assignee", copy.assignee, icon(User), spec, disabled, hint));
  }
  if (properties.labels !== undefined) {
    entries.push(checksEntry(copy.labels, icon(Tag), properties.labels, disabled, hint));
  }
  return entries;
}
