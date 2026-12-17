import * as stylex from "@stylexjs/stylex";
import { SlidersHorizontal } from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/dropdown-menu";

const styles = stylex.create({
  trigger: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: "12px",
    gap: "6px",
    height: "24px",
    paddingInline: "8px",
  },
});

/** The grouping values a team view can show, with the labels the menu uses. */
export const GROUP_BY_LABELS: Readonly<Record<string, string>> = {
  status: "Status",
  assignee: "Assignee",
  priority: "Priority",
  project: "Project",
  none: "No grouping",
};

/** The ordering values a team view can show, with the labels the menu uses. */
export const ORDER_BY_LABELS: Readonly<Record<string, string>> = {
  manual: "Manual",
  priority: "Priority",
  dueDate: "Due date",
  updatedAt: "Last updated",
  createdAt: "Created",
};

export type DisplayMenuProps = {
  groupBy: string;
  orderBy: string;
  onChange(patch: { groupBy?: string; orderBy?: string }): void;
};

/** The `Display` menu: how the rows are grouped and ordered. Board layout is chosen by the toggle. */
export function DisplayMenu({ groupBy, orderBy, onChange }: DisplayMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Display" {...stylex.props(styles.trigger)}>
        <SlidersHorizontal size={12} aria-hidden />
        <span>Display</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Grouping</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={groupBy}
          onValueChange={(next) => onChange({ groupBy: String(next) })}
        >
          {Object.entries(GROUP_BY_LABELS).map(([value, label]) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Ordering</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={orderBy}
          onValueChange={(next) => onChange({ orderBy: String(next) })}
        >
          {Object.entries(ORDER_BY_LABELS).map(([value, label]) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
