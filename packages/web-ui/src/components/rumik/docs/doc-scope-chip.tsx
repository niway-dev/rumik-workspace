import * as stylex from "@stylexjs/stylex";
import { ChevronDown, Lock } from "lucide-react";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../ui/dropdown-menu";
import { propStyles } from "./doc-prop-styles";
import {
  docScopeConfirmation,
  docScopeMove,
  isPrivateScope,
  type DocScopeOption,
} from "./doc-scope";

function ScopeMark({ option }: { option: Pick<DocScopeOption, "kind" | "teamKey"> }) {
  if (option.kind === "private") {
    return <Lock size={13} aria-hidden {...stylex.props(propStyles.privateInk)} />;
  }
  return (
    <span aria-hidden {...stylex.props(propStyles.mark)}>
      {option.kind === "workspace" ? "WS" : (option.teamKey ?? "").slice(0, 2)}
    </span>
  );
}

export type DocScopeChipProps = {
  /** The doc's current scope: `ws`, `team:<id>` or `user:<memberId>`. */
  scopeKey: string;
  /** What the chip says; it may name a scope that is not in `options` (a team the viewer left). */
  label: string;
  options: readonly DocScopeOption[];
  /** Asked once a move is chosen (and confirmed, when it changes who can read the doc). */
  onChange?(toScopeKey: string): void;
  disabled?: boolean;
};

/**
 * Where the doc lives, as a chip with a menu: the workspace, each team of the member, Private. A
 * move that publishes a private doc, or hides a published one, asks first; the app decides which
 * mutation runs (`docScopeMove`). With no `onChange` the chip only shows the scope.
 */
export function DocScopeChip({
  scopeKey,
  label,
  options,
  onChange,
  disabled = false,
}: DocScopeChipProps) {
  const [pending, setPending] = useState<DocScopeOption | null>(null);
  const current =
    options.find((option) => option.scopeKey === scopeKey) ??
    ({
      scopeKey,
      label,
      kind: isPrivateScope(scopeKey) ? "private" : scopeKey === "ws" ? "workspace" : "team",
    } satisfies DocScopeOption);
  const body = (
    <>
      <ScopeMark option={current} />
      <span {...stylex.props(current.kind === "private" && propStyles.privateInk)}>{label}</span>
    </>
  );
  if (onChange === undefined) {
    return (
      <span
        aria-label={`Scope: ${label}`}
        {...stylex.props(propStyles.chip, propStyles.chipStatic)}
      >
        {body}
      </span>
    );
  }
  const choose = (next: string) => {
    const option = options.find((entry) => entry.scopeKey === next);
    if (option === undefined || option.disabled) return;
    const move = docScopeMove(scopeKey, next);
    if (move === "none") return;
    if (docScopeConfirmation(move, option.label) === null) onChange(next);
    else setPending(option);
  };
  const confirmation =
    pending === null
      ? null
      : docScopeConfirmation(docScopeMove(scopeKey, pending.scopeKey), pending.label);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={disabled}
          aria-label={`Scope: ${label}`}
          {...stylex.props(propStyles.chip)}
        >
          {body}
          <ChevronDown size={12} aria-hidden {...stylex.props(propStyles.chevron)} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuRadioGroup value={scopeKey} onValueChange={(next) => choose(String(next))}>
            {options.map((option) => (
              <DropdownMenuRadioItem
                key={option.scopeKey}
                value={option.scopeKey}
                disabled={option.disabled}
                title={option.reason}
              >
                <ScopeMark option={option} />
                {option.label}
                {option.disabled && option.reason !== undefined ? (
                  <span {...stylex.props(propStyles.menuReason)}>Owner only</span>
                ) : null}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => (open ? undefined : setPending(null))}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmation?.title ?? ""}</AlertDialogTitle>
            <AlertDialogDescription>{confirmation?.description ?? ""}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const target = pending;
                setPending(null);
                if (target !== null) onChange(target.scopeKey);
              }}
            >
              {confirmation?.action ?? "Move"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
