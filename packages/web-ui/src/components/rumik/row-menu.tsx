import * as stylex from "@stylexjs/stylex";
import { Minus, MoreHorizontal } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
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
  option: {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
    whiteSpace: "normal",
  },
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
  label: { overflowWrap: "anywhere" },
  trailing: { color: v5.ink3, flex: "0 0 auto", fontSize: typeScale.small },
  mixedMark: {
    alignItems: "center",
    color: "currentColor",
    display: "inline-flex",
    insetInlineEnd: "0.5rem",
    pointerEvents: "none",
    position: "absolute",
  },
  shortcut: { fontFamily: v5.fontMono },
});

type OptionalField<T> = T | undefined;

export type MenuItemEntry = {
  kind: "item";
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  hint?: string;
  trailing?: string;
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
  trailing?: string;
  title?: string;
  disabled?: boolean;
  entries: MenuEntry[];
};

export type MenuChoiceOption = {
  value: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  trailing?: string;
  title?: string;
  disabled?: boolean;
};

export type MenuChoiceEntry = {
  kind: "choice";
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  hint?: string;
  trailing?: string;
  title?: string;
  disabled?: boolean;
  /** `null` means mixed: no option is marked. */
  value: string | null;
  options: MenuChoiceOption[];
  extra?: MenuEntry[];
  movesFocus?: boolean;
  onPick(value: string): void;
};

export type MenuCheckOption = {
  value: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  trailing?: string;
  state: "on" | "off" | "mixed";
  disabled?: boolean;
};

export type MenuChecksEntry = {
  kind: "checks";
  id: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  trailing?: string;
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
    select(entry: { movesFocus?: boolean | undefined; onSelect(): void }) {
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

type Select = (entry: { movesFocus?: boolean | undefined; onSelect(): void }) => void;

function hasIcon(entry: MenuEntry): boolean {
  return entry.kind !== "separator" && entry.icon !== undefined;
}

function IconSlot({ icon, hasIcons }: { icon: OptionalField<ReactNode>; hasIcons: boolean }) {
  if (!hasIcons) return null;
  return (
    <span {...stylex.props(styles.iconSlot)} aria-hidden>
      {icon}
    </span>
  );
}

function Shortcut({ shortcut }: { shortcut: OptionalField<string> }) {
  return shortcut === undefined ? null : (
    <DropdownMenuShortcut aria-hidden style={styles.shortcut}>
      {shortcut}
    </DropdownMenuShortcut>
  );
}

function useRowAria(label: string, hint: OptionalField<string>, trailing: OptionalField<string>) {
  const hintId = useId();
  const trailingId = useId();
  const describedBy = [
    hint === undefined ? null : hintId,
    trailing === undefined ? null : trailingId,
  ]
    .filter((id): id is string => id !== null)
    .join(" ");
  return {
    hintId,
    trailingId,
    aria:
      describedBy === "" ? {} : ({ "aria-label": label, "aria-describedby": describedBy } as const),
  };
}

function RowContent({
  icon,
  label,
  hint,
  trailing,
  shortcut,
  hasIcons,
  hintId,
  trailingId,
}: {
  icon: OptionalField<ReactNode>;
  label: string;
  hint: OptionalField<string>;
  trailing: OptionalField<string>;
  shortcut?: OptionalField<string>;
  hasIcons: boolean;
  hintId?: string;
  trailingId?: string;
}) {
  return (
    <>
      <IconSlot icon={icon} hasIcons={hasIcons} />
      <span {...stylex.props(styles.option)}>
        <span {...stylex.props(styles.label)}>{label}</span>
        {hint === undefined ? null : (
          <span {...(hintId === undefined ? null : { id: hintId })} {...stylex.props(styles.hint)}>
            {hint}
          </span>
        )}
      </span>
      {trailing === undefined ? null : (
        <span
          {...(trailingId === undefined ? null : { id: trailingId })}
          {...stylex.props(styles.trailing)}
        >
          {trailing}
        </span>
      )}
      <Shortcut shortcut={shortcut} />
    </>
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
  const row = useRowAria(entry.label, entry.hint, entry.trailing);
  return (
    <DropdownMenuItem
      variant={entry.destructive ? "destructive" : "default"}
      {...row.aria}
      disabled={entry.disabled ?? false}
      title={entry.title}
      onClick={() => select(entry)}
    >
      <RowContent
        icon={entry.icon}
        label={entry.label}
        hint={entry.hint}
        trailing={entry.trailing}
        shortcut={entry.shortcut}
        hasIcons={hasIcons}
        hintId={idFor(entry.hint, row.hintId)}
        trailingId={idFor(entry.trailing, row.trailingId)}
      />
    </DropdownMenuItem>
  );
}

function idFor(value: OptionalField<string>, id: string): OptionalField<string> {
  return value === undefined ? undefined : id;
}

function ChoiceOptionRow({ option, hasIcons }: { option: MenuChoiceOption; hasIcons: boolean }) {
  const row = useRowAria(option.label, option.hint, option.trailing);
  return (
    <DropdownMenuRadioItem
      value={option.value}
      disabled={option.disabled ?? false}
      title={option.title}
      closeOnClick
      indicatorSide="end"
      {...row.aria}
    >
      <RowContent
        icon={option.icon}
        label={option.label}
        hint={option.hint}
        trailing={option.trailing}
        hasIcons={hasIcons}
        hintId={idFor(option.hint, row.hintId)}
        trailingId={idFor(option.trailing, row.trailingId)}
      />
    </DropdownMenuRadioItem>
  );
}

function ChoiceOptions({ entry, select }: { entry: MenuChoiceEntry; select: Select }) {
  const hasIcons = entry.options.some((option) => option.icon !== undefined);
  return (
    <DropdownMenuRadioGroup
      value={entry.value}
      onValueChange={(next) => {
        if (typeof next !== "string" || next === entry.value) return;
        select({ movesFocus: entry.movesFocus, onSelect: () => entry.onPick(next) });
      }}
    >
      {entry.options.map((option) => (
        <ChoiceOptionRow key={option.value} option={option} hasIcons={hasIcons} />
      ))}
    </DropdownMenuRadioGroup>
  );
}

function CheckOptionRow({
  option,
  state,
  hasIcons,
  onCheckedChange,
}: {
  option: MenuCheckOption;
  state: "on" | "off" | "mixed";
  hasIcons: boolean;
  onCheckedChange(checked: boolean): void;
}) {
  const row = useRowAria(option.label, option.hint, option.trailing);
  return (
    <DropdownMenuCheckboxItem
      checked={state === "on"}
      {...(state === "mixed" ? { "aria-checked": "mixed" as const } : null)}
      disabled={option.disabled ?? false}
      closeOnClick={false}
      indicatorSide="end"
      onCheckedChange={onCheckedChange}
      {...row.aria}
    >
      <RowContent
        icon={option.icon}
        label={option.label}
        hint={option.hint}
        trailing={option.trailing}
        hasIcons={hasIcons}
        hintId={idFor(option.hint, row.hintId)}
        trailingId={idFor(option.trailing, row.trailingId)}
      />
      {state === "mixed" ? (
        <span {...stylex.props(styles.mixedMark)} aria-hidden>
          <Minus size={14} />
        </span>
      ) : null}
    </DropdownMenuCheckboxItem>
  );
}

function ChecksOptions({ entry }: { entry: MenuChecksEntry }) {
  const [overrides, setOverrides] = useState<Record<string, "on" | "off">>({});
  const latest = useRef(overrides);
  latest.current = overrides;
  const hasIcons = entry.options.some((option) => option.icon !== undefined);
  const setOption = (value: string, checked: boolean) => {
    const nextOverrides = { ...latest.current, [value]: checked ? "on" : "off" } as Record<
      string,
      "on" | "off"
    >;
    latest.current = nextOverrides;
    setOverrides(nextOverrides);
    const next = entry.options
      .filter((option) => (nextOverrides[option.value] ?? option.state) === "on")
      .map((option) => option.value);
    entry.onToggle(value, checked, next);
  };
  return (
    <>
      {entry.options.map((option) => (
        <CheckOptionRow
          key={option.value}
          option={option}
          state={overrides[option.value] ?? option.state}
          hasIcons={hasIcons}
          onCheckedChange={(next) => setOption(option.value, next)}
        />
      ))}
    </>
  );
}

function OptionMenu({
  entry,
  hasIcons,
  select,
}: {
  entry: MenuChoiceEntry | MenuChecksEntry;
  hasIcons: boolean;
  select: Select;
}) {
  const row = useRowAria(entry.label, entry.hint, entry.trailing);
  const trigger = (
    <RowContent
      icon={entry.icon}
      label={entry.label}
      hint={entry.hint}
      trailing={entry.trailing}
      shortcut={entry.kind === "choice" ? entry.shortcut : undefined}
      hasIcons={hasIcons}
      hintId={idFor(entry.hint, row.hintId)}
      trailingId={idFor(entry.trailing, row.trailingId)}
    />
  );
  if (entry.disabled) {
    return (
      <DropdownMenuItem disabled title={entry.title} {...row.aria}>
        {trigger}
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger title={entry.title} {...row.aria}>
        {trigger}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent {...stylex.props(styles.menu)}>
        {entry.kind === "choice" ? (
          <>
            <ChoiceOptions entry={entry} select={select} />
            {entry.extra === undefined ? null : <Entries entries={entry.extra} select={select} />}
          </>
        ) : (
          <ChecksOptions entry={entry} />
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function SubmenuEntry({
  entry,
  select,
  hasIcons,
}: {
  entry: MenuSubmenuEntry;
  select: Select;
  hasIcons: boolean;
}) {
  const row = useRowAria(entry.label, entry.hint, entry.trailing);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger title={entry.title} {...row.aria}>
        <RowContent
          icon={entry.icon}
          label={entry.label}
          hint={entry.hint}
          trailing={entry.trailing}
          shortcut={entry.shortcut}
          hasIcons={hasIcons}
          hintId={idFor(entry.hint, row.hintId)}
          trailingId={idFor(entry.trailing, row.trailingId)}
        />
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent {...stylex.props(styles.menu)}>
        <Entries entries={entry.entries} select={select} />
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
      return <OptionMenu key={entry.id} entry={entry} hasIcons={hasIcons} select={select} />;
    }
    if (entry.disabled) {
      const off: MenuItemEntry = { ...entry, kind: "item", onSelect: () => undefined };
      return <Entry key={entry.id} entry={off} select={select} hasIcons={hasIcons} />;
    }
    return <SubmenuEntry key={entry.id} entry={entry} select={select} hasIcons={hasIcons} />;
  });
}

function LazyEntries({ entries, select }: { entries: () => MenuEntry[]; select: Select }) {
  return <Entries entries={entries()} select={select} />;
}

function LazyProperty({ entry }: { entry: () => MenuChoiceEntry | MenuChecksEntry }) {
  const current = entry();
  return current.kind === "choice" ? (
    <ChoiceOptions entry={current} select={(picked) => picked.onSelect()} />
  ) : (
    <ChecksOptions entry={current} />
  );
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

/** How long a closed menu keeps returning focus to a row or card a move remounted. */
const FOCUS_RETURN_WINDOW_MS = 2000;

/**
 * Returns focus to the element the resolver names, also after a row or card remounts in another
 * group: it waits for a later mutation while focus is on the page, and never takes focus from
 * another control. See docs/features/issues.md (Property shortcuts).
 */
function restoreFocusTo(find: () => HTMLElement | null): void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const focusIfFree = () => {
    if (stopped) return;
    const target = find();
    if (target === null || !target.isConnected) return;
    const active = document.activeElement;
    if (active === target || target.contains(active)) return;
    if (active === null || active === document.body || !active.isConnected) {
      target.focus({ preventScroll: true });
    }
  };
  focusIfFree();
  const observer = new MutationObserver(focusIfFree);
  observer.observe(document.body, { childList: true, subtree: true });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    if (timer !== undefined) clearTimeout(timer);
    window.removeEventListener("pointerdown", stop, true);
  };
  timer = setTimeout(stop, FOCUS_RETURN_WINDOW_MS);
  window.addEventListener("pointerdown", stop, true);
}

/**
 * One controlled menu opened without a trigger, positioned against the element the resolver reads
 * from the live DOM. It closes when that element leaves the screen and returns focus to it on
 * close. See docs/features/issues.md (Property shortcuts).
 */
export function RowAnchoredMenu({
  label,
  entry,
  anchor,
  onClose,
}: {
  label: string;
  entry: MenuChoiceEntry;
  anchor: () => HTMLElement | null;
  onClose(): void;
}) {
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    if (anchorRef.current() === null) closeRef.current();
  }, []);

  useEffect(() => {
    const observer = new MutationObserver(() => {
      if (anchorRef.current() === null) closeRef.current();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      restoreFocusTo(() => anchorRef.current());
    };
  }, []);

  return (
    <DropdownMenu
      open
      onOpenChange={(open) => {
        if (!open) closeRef.current();
      }}
    >
      <DropdownMenuContent
        anchor={anchor}
        aria-label={label}
        align="start"
        side="bottom"
        finalFocus={() => false}
        {...stylex.props(styles.menu)}
      >
        <LazyProperty entry={() => entry} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function RowPropertyMenuButton({
  label,
  entry,
  disabled = false,
  title,
  tabIndex,
  size = "sm",
  onOpenChange,
  dataBulkProperty,
  children,
}: {
  label: string;
  entry: () => MenuChoiceEntry | MenuChecksEntry;
  disabled?: boolean;
  title?: string | undefined;
  tabIndex?: number | undefined;
  size?: "icon-xs" | "icon-sm" | "sm";
  children?: ReactNode;
  onOpenChange?: (open: boolean) => void;
  dataBulkProperty?: string;
}) {
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size={size}
            aria-label={label}
            title={title}
            disabled={disabled}
            tabIndex={tabIndex}
            {...(dataBulkProperty === undefined ? {} : { "data-bulk-property": dataBulkProperty })}
          />
        }
      >
        {children ?? label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" {...stylex.props(styles.menu)}>
        <LazyProperty entry={entry} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
