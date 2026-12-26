"use client";

import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import * as stylex from "@stylexjs/stylex";
import type { ComponentProps, KeyboardEvent, MouseEvent, ReactElement, ReactNode } from "react";

import {
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";

const styles = stylex.create({
  area: {
    display: "contents",
  },
});

const ContextMenu = (props: ComponentProps<typeof ContextMenuPrimitive.Root>) => (
  <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />
);

const isContextMenuKey = (event: { key: string; shiftKey: boolean }) =>
  event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");

const openContextMenu = (element: Element) => {
  const box = element.getBoundingClientRect();
  element.dispatchEvent(
    new window.MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: box.left + Math.min(box.width / 2, 24),
      clientY: box.top + box.height / 2,
    }),
  );
};

const TEXT_ENTRY = "input, textarea, [contenteditable]:not([contenteditable='false'])";

const isTextEntry = (target: EventTarget | null) =>
  target instanceof Element && target.closest(TEXT_ENTRY) !== null;

// See docs/features/docs-bank.md
const ContextMenuTrigger = ({
  children,
  render,
}: {
  children: ReactNode;
  render?: ReactElement<Record<string, unknown>> | undefined;
}) => (
  <ContextMenuPrimitive.Trigger
    data-slot="context-menu-trigger"
    render={render ?? <div {...stylex.props(styles.area)} />}
    onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || !isContextMenuKey(event) || isTextEntry(event.target)) return;
      event.preventDefault();
      openContextMenu(event.target as Element);
    }}
    onContextMenu={(event: MouseEvent<HTMLDivElement> & { preventBaseUIHandler?(): void }) => {
      if (isTextEntry(event.target)) {
        event.preventBaseUIHandler?.();
        return;
      }
      // Keep this check, or a right click in a popup portalled from the row opens the row's menu: docs/features/docs-bank.md
      if (event.currentTarget.contains(event.target as Node)) return;
      event.preventDefault();
      event.preventBaseUIHandler?.();
    }}
  >
    {children}
  </ContextMenuPrimitive.Trigger>
);

const ContextMenuContent = (props: ComponentProps<typeof DropdownMenuContent>) => (
  <DropdownMenuContent align="start" side="bottom" sideOffset={0} {...props} />
);

export {
  ContextMenu,
  ContextMenuContent,
  DropdownMenuCheckboxItem as ContextMenuCheckboxItem,
  DropdownMenuGroup as ContextMenuGroup,
  DropdownMenuItem as ContextMenuItem,
  DropdownMenuLabel as ContextMenuLabel,
  DropdownMenuRadioGroup as ContextMenuRadioGroup,
  DropdownMenuRadioItem as ContextMenuRadioItem,
  DropdownMenuSeparator as ContextMenuSeparator,
  DropdownMenuShortcut as ContextMenuShortcut,
  DropdownMenuSub as ContextMenuSub,
  DropdownMenuSubContent as ContextMenuSubContent,
  DropdownMenuSubTrigger as ContextMenuSubTrigger,
  ContextMenuTrigger,
  isContextMenuKey,
  isTextEntry,
  openContextMenu,
};
