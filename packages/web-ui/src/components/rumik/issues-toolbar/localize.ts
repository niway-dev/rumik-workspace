import { useMemo } from "react";
import { useUiCopy, useUiLocale } from "../../../lib/copy/context";
import type { FilterMenuGroup } from "./types";

/**
 * The filter bar's fields and fixed values in the app's language. Names a team wrote (statuses,
 * labels, people, projects) stay as given, and in English the groups are returned untouched.
 */
export function useLocalizedFilterGroups(
  groups: readonly FilterMenuGroup[],
): readonly FilterMenuGroup[] {
  const copy = useUiCopy().issues;
  const translate = useUiLocale() !== undefined;
  return useMemo(() => {
    if (!translate) return groups;
    const fields: Record<string, string> = copy.filterFields;
    const values: Record<string, Record<string, string>> = {
      statusCategory: copy.categories,
      priority: copy.priorities,
      due: copy.dueOptions,
      lease: copy.leaseOptions,
      assignee: { me: copy.groups.me, none: copy.groups.unassigned },
      project: { none: copy.groups.noProject },
    };
    return groups.map((group) => ({
      ...group,
      label: fields[group.field] ?? group.label,
      options: group.options.map((option) => ({
        ...option,
        label: values[group.field]?.[option.value] ?? option.label,
      })),
    }));
  }, [copy, groups, translate]);
}
