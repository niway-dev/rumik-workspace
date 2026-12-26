import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../ui/dropdown-menu";
import { propStyles } from "./doc-prop-styles";
import { useUiCopy } from "../../../lib/copy/context";

export const DOC_STATUSES = ["draft", "in_review", "published", "deprecated"] as const;

const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  in_review: "In review",
  published: "Published",
  deprecated: "Deprecated",
};

// The dot is the colour; the chip around it stays neutral.
const STATUS_DOT: Record<string, string> = {
  draft: v5.ink3,
  in_review: v5.review,
  published: v5.live,
  deprecated: v5.danger,
};

/** The label of a doc status (`in_review` is `In review`); an unknown status shows as it is. */
export const docStatusLabel = (status: string): string => STATUS_LABEL[status] ?? status;

/** The colour of a doc status dot; an unknown status is grey. */
export const docStatusColor = (status: string): string => STATUS_DOT[status] ?? STATUS_DOT.draft!;

export type DocStatusChipProps = {
  status: string;
  onChange(status: string): void;
  disabled?: boolean;
};

/** The doc status as a chip with a coloured dot; it opens a menu of the four statuses. */
export function DocStatusChip({ status, onChange, disabled = false }: DocStatusChipProps) {
  const copy = useUiCopy().docs.status;
  const names = copy as Partial<Record<string, unknown>>;
  const nameOf = (value: string) => {
    const named = names[value];
    return typeof named === "string" ? named : docStatusLabel(value);
  };
  const label = nameOf(status);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={copy.aria({ label })}
        {...stylex.props(propStyles.chip)}
      >
        <span
          aria-hidden
          data-testid="doc-status-dot"
          {...stylex.props(propStyles.dot)}
          style={{ backgroundColor: docStatusColor(status) }}
        />
        <span>{label}</span>
        <ChevronDown size={12} aria-hidden {...stylex.props(propStyles.chevron)} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup value={status} onValueChange={(next) => onChange(String(next))}>
          {DOC_STATUSES.map((entry) => (
            <DropdownMenuRadioItem key={entry} value={entry}>
              <span
                aria-hidden
                {...stylex.props(propStyles.dot)}
                style={{ backgroundColor: docStatusColor(entry) }}
              />
              {nameOf(entry)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
