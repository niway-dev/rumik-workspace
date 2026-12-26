import * as stylex from "@stylexjs/stylex";
import { MoreHorizontal } from "lucide-react";
import { useId, useRef, type ReactElement, type ReactNode } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

const styles = stylex.create({
  menu: { maxWidth: "min(320px, calc(100vw - 24px))" },
  option: { display: "flex", flexDirection: "column", gap: "2px", whiteSpace: "normal" },
  hint: { color: v5.ink3, fontSize: typeScale.small },
});

export type MenuItemEntry = {
  kind: "item";
  id: string;
  label: string;
  hint?: string | undefined;
  title?: string | undefined;
  disabled?: boolean | undefined;
  destructive?: boolean | undefined;
  // Set this on an action that moves focus, or the closing menu takes it back: docs/features/docs-bank.md
  movesFocus?: boolean | undefined;
  onSelect(): void;
};

export type MenuSubmenuEntry = {
  kind: "submenu";
  id: string;
  label: string;
  hint?: string | undefined;
  disabled?: boolean | undefined;
  entries: MenuEntry[];
};

export type MenuEntry = MenuItemEntry | MenuSubmenuEntry | { kind: "separator"; id: string };

function useMenuHandoff() {
  const handedOff = useRef(false);
  const pending = useRef<(() => void) | null>(null);
  return {
    select(entry: MenuItemEntry) {
      if (!entry.movesFocus) return entry.onSelect();
      handedOff.current = true;
      pending.current = entry.onSelect;
    },
    onOpenChange(open: boolean) {
      if (!open) return;
      handedOff.current = false;
      pending.current = null;
    },
    onOpenChangeComplete(open: boolean) {
      if (open) return;
      const run = pending.current;
      pending.current = null;
      run?.();
    },
    finalFocus: () => (handedOff.current ? false : null),
  };
}

type Select = (entry: MenuItemEntry) => void;

function Entry({ entry, select }: { entry: MenuItemEntry; select: Select }) {
  const id = useId();
  const { hint } = entry;
  return (
    <DropdownMenuItem
      variant={entry.destructive ? "destructive" : "default"}
      {...(hint === undefined ? null : { "aria-label": entry.label, "aria-describedby": id })}
      disabled={entry.disabled ?? false}
      title={entry.title}
      onClick={() => select(entry)}
    >
      {hint === undefined ? (
        entry.label
      ) : (
        <span {...stylex.props(styles.option)}>
          <span>{entry.label}</span>
          <span id={id} {...stylex.props(styles.hint)}>
            {hint}
          </span>
        </span>
      )}
    </DropdownMenuItem>
  );
}

function Entries({ entries, select }: { entries: MenuEntry[]; select: Select }) {
  return entries.map((entry) => {
    if (entry.kind === "separator") return <DropdownMenuSeparator key={entry.id} />;
    if (entry.kind === "item") return <Entry key={entry.id} entry={entry} select={select} />;
    if (entry.disabled) {
      const off: MenuItemEntry = { ...entry, kind: "item", onSelect: () => undefined };
      return <Entry key={entry.id} entry={off} select={select} />;
    }
    return (
      <DropdownMenuSub key={entry.id}>
        <DropdownMenuSubTrigger>{entry.label}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent {...stylex.props(styles.menu)}>
          <Entries entries={entry.entries} select={select} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  });
}

function LazyEntries({ entries, select }: { entries: () => MenuEntry[]; select: Select }) {
  return <Entries entries={entries()} select={select} />;
}

export function RowContextMenu({
  label,
  entries,
  onOpenChange,
  render,
  children,
}: {
  label: string;
  entries: () => MenuEntry[];
  onOpenChange?: (open: boolean) => void;
  render?: ReactElement<Record<string, unknown>>;
  children: ReactNode;
}) {
  const handoff = useMenuHandoff();
  return (
    <ContextMenu
      onOpenChange={(open) => {
        handoff.onOpenChange(open);
        onOpenChange?.(open);
      }}
      onOpenChangeComplete={handoff.onOpenChangeComplete}
    >
      <ContextMenuTrigger render={render}>{children}</ContextMenuTrigger>
      <ContextMenuContent
        aria-label={label}
        finalFocus={handoff.finalFocus}
        {...stylex.props(styles.menu)}
      >
        <LazyEntries entries={entries} select={handoff.select} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function RowMenuButton({
  label,
  entries,
  disabled = false,
  title,
  tabIndex,
  size = "icon-sm",
  onOpenChange,
  children,
}: {
  label: string;
  entries: () => MenuEntry[];
  disabled?: boolean;
  title?: string | undefined;
  tabIndex?: number | undefined;
  size?: "icon-xs" | "icon-sm" | "sm";
  children?: ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  const handoff = useMenuHandoff();
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        handoff.onOpenChange(open);
        onOpenChange?.(open);
      }}
      onOpenChangeComplete={handoff.onOpenChangeComplete}
    >
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size={size}
            aria-label={label}
            title={title}
            disabled={disabled}
            tabIndex={tabIndex}
          />
        }
      >
        {children ?? <MoreHorizontal size={14} aria-hidden />}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        finalFocus={handoff.finalFocus}
        {...stylex.props(styles.menu)}
      >
        <LazyEntries entries={entries} select={handoff.select} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
