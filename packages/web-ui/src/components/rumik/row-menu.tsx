import * as stylex from "@stylexjs/stylex";
import { Minus, MoreHorizontal } from "lucide-react";
import { useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

const styles = stylex.create({
  menu: { maxWidth: "min(320px, calc(100vw - 24px))" },
  option: { display: "flex", flexDirection: "column", gap: "2px", whiteSpace: "normal" },
  hint: { color: v5.ink3, fontSize: typeScale.small },
  iconSlot: {
    alignItems: "center",
    color: "currentColor",
    display: "inline-flex",
    flex: "0 0 14px",
    height: "14px",
    justifyContent: "center",
    width: "14px",
  },
  label: { flex: "1 1 auto", minWidth: 0, overflowWrap: "anywhere" },
  trailing: { color: v5.ink3, flex: "0 0 auto", fontSize: typeScale.small },
  trailingHint: { marginInlineStart: "auto" },
  mixedMark: {
    alignItems: "center",
    color: "currentColor",
    display: "inline-flex",
    insetInlineEnd: "0.5rem",
    pointerEvents: "none",
    position: "absolute",
  },
});

type OptionalField<T> = T | undefined;

export type MenuItemEntry = {
  kind: "item";
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  hint?: string;
  title?: string;
  disabled?: boolean;
  destructive?: boolean;
  // Set this on an action that moves focus, or the closing menu takes it back: docs/features/docs-bank.md
  movesFocus?: boolean;
  onSelect(): void;
};

export type MenuSubmenuEntry = {
  kind: "submenu";
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  hint?: string;
  title?: string;
  disabled?: boolean;
  entries: MenuEntry[];
};

export type MenuChoiceOption = {
  value: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  title?: string;
  disabled?: boolean;
};

export type MenuChoiceEntry = {
  kind: "choice";
  id: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  title?: string;
  disabled?: boolean;
  /** `null` means mixed: no option is marked. */
  value: string | null;
  options: MenuChoiceOption[];
  onPick(value: string): void;
};

export type MenuCheckOption = {
  value: string;
  label: string;
  icon?: ReactNode;
  state: "on" | "off" | "mixed";
  disabled?: boolean;
};

export type MenuChecksEntry = {
  kind: "checks";
  id: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  title?: string;
  disabled?: boolean;
  options: MenuCheckOption[];
  onToggle(value: string, checked: boolean, next: string[]): void;
};

export type MenuEntry =
  | MenuItemEntry
  | MenuSubmenuEntry
  | MenuChoiceEntry
  | MenuChecksEntry
  | { kind: "separator"; id: string };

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

function hasIcon(entry: MenuEntry): boolean {
  return entry.kind !== "separator" && entry.icon !== undefined;
}

function IconSlot({ icon, hasIcons }: { icon: OptionalField<ReactNode>; hasIcons: boolean }) {
  if (!hasIcons) return null;
  return (
    <span {...stylex.props(styles.iconSlot)} aria-hidden={icon === undefined ? true : undefined}>
      {icon}
    </span>
  );
}

function Shortcut({ shortcut }: { shortcut: OptionalField<string> }) {
  return shortcut === undefined ? null : (
    <DropdownMenuShortcut aria-hidden>{shortcut}</DropdownMenuShortcut>
  );
}

function RowContent({
  icon,
  label,
  hint,
  shortcut,
  hasIcons,
  hintId,
}: {
  icon: OptionalField<ReactNode>;
  label: string;
  hint: OptionalField<string>;
  shortcut: OptionalField<string>;
  hasIcons: boolean;
  hintId?: string;
}) {
  if (hasIcons) {
    return (
      <>
        <IconSlot icon={icon} hasIcons />
        <span {...stylex.props(styles.label)}>{label}</span>
        {hint === undefined ? null : (
          <span
            {...(hintId === undefined ? null : { id: hintId })}
            {...stylex.props(styles.trailing, styles.trailingHint)}
          >
            {hint}
          </span>
        )}
        <Shortcut shortcut={shortcut} />
      </>
    );
  }
  if (hint === undefined) {
    return (
      <>
        {label}
        <Shortcut shortcut={shortcut} />
      </>
    );
  }
  return (
    <span {...stylex.props(styles.option)}>
      <span>{label}</span>
      <span id={hintId} {...stylex.props(styles.hint)}>
        {hint}
      </span>
    </span>
  );
}

function Entry({
  entry,
  select,
  hasIcons,
}: {
  entry: MenuItemEntry;
  select: Select;
  hasIcons: boolean;
}) {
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
      <RowContent
        icon={entry.icon}
        label={entry.label}
        hint={entry.hint}
        shortcut={entry.shortcut}
        hasIcons={hasIcons}
        {...(hint === undefined ? {} : { hintId: id })}
      />
    </DropdownMenuItem>
  );
}

function ChoiceOptions({ entry }: { entry: MenuChoiceEntry }) {
  const hasIcons = entry.options.some((option) => option.icon !== undefined);
  return (
    <DropdownMenuRadioGroup
      value={entry.value}
      onValueChange={(next) => {
        if (typeof next !== "string" || next === entry.value) return;
        entry.onPick(next);
      }}
    >
      {entry.options.map((option) => (
        <DropdownMenuRadioItem
          key={option.value}
          value={option.value}
          disabled={option.disabled ?? false}
          title={option.title}
          closeOnClick
          indicatorSide="end"
        >
          <IconSlot icon={option.icon} hasIcons={hasIcons} />
          <span {...stylex.props(styles.label)}>{option.label}</span>
          {option.hint === undefined ? null : (
            <span {...stylex.props(styles.trailing, styles.trailingHint)}>{option.hint}</span>
          )}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

function ChecksOptions({ entry }: { entry: MenuChecksEntry }) {
  const [states, setStates] = useState<Record<string, "on" | "off" | "mixed">>(() =>
    Object.fromEntries(entry.options.map((option) => [option.value, option.state])),
  );
  const latest = useRef(states);
  latest.current = states;
  const hasIcons = entry.options.some((option) => option.icon !== undefined);
  const setOption = (value: string, checked: boolean) => {
    const nextStates = { ...latest.current, [value]: checked ? "on" : "off" } as Record<
      string,
      "on" | "off" | "mixed"
    >;
    latest.current = nextStates;
    setStates(nextStates);
    const next = entry.options
      .filter((option) => nextStates[option.value] === "on")
      .map((option) => option.value);
    entry.onToggle(value, checked, next);
  };
  return (
    <>
      {entry.options.map((option) => {
        const state = states[option.value] ?? option.state;
        const checked = state === "on";
        return (
          <DropdownMenuCheckboxItem
            key={option.value}
            checked={checked}
            {...(state === "mixed" ? { "aria-checked": "mixed" as const } : null)}
            disabled={option.disabled ?? false}
            closeOnClick={false}
            indicatorSide="end"
            onCheckedChange={(next) => setOption(option.value, next)}
          >
            <IconSlot icon={option.icon} hasIcons={hasIcons} />
            <span {...stylex.props(styles.label)}>{option.label}</span>
            {state === "mixed" ? (
              <span {...stylex.props(styles.mixedMark)} aria-hidden>
                <Minus size={14} />
              </span>
            ) : null}
          </DropdownMenuCheckboxItem>
        );
      })}
    </>
  );
}

function OptionMenu({
  entry,
  hasIcons,
}: {
  entry: MenuChoiceEntry | MenuChecksEntry;
  hasIcons: boolean;
}) {
  const trigger = (
    <RowContent
      icon={entry.icon}
      label={entry.label}
      hint={entry.hint}
      shortcut={undefined}
      hasIcons={hasIcons}
    />
  );
  if (entry.disabled) {
    return (
      <DropdownMenuItem disabled title={entry.title}>
        {trigger}
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger title={entry.title}>{trigger}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent {...stylex.props(styles.menu)}>
        {entry.kind === "choice" ? (
          <ChoiceOptions entry={entry} />
        ) : (
          <ChecksOptions entry={entry} />
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function Entries({ entries, select }: { entries: MenuEntry[]; select: Select }) {
  const hasIcons = entries.some(hasIcon);
  return entries.map((entry) => {
    if (entry.kind === "separator") return <DropdownMenuSeparator key={entry.id} />;
    if (entry.kind === "item") {
      return <Entry key={entry.id} entry={entry} select={select} hasIcons={hasIcons} />;
    }
    if (entry.kind === "choice" || entry.kind === "checks") {
      return <OptionMenu key={entry.id} entry={entry} hasIcons={hasIcons} />;
    }
    if (entry.disabled) {
      const off: MenuItemEntry = { ...entry, kind: "item", onSelect: () => undefined };
      return <Entry key={entry.id} entry={off} select={select} hasIcons={hasIcons} />;
    }
    return (
      <DropdownMenuSub key={entry.id}>
        <DropdownMenuSubTrigger title={entry.title}>
          <RowContent
            icon={entry.icon}
            label={entry.label}
            hint={entry.hint}
            shortcut={entry.shortcut}
            hasIcons={hasIcons}
          />
        </DropdownMenuSubTrigger>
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
