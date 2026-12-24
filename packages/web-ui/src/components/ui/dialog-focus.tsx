import * as React from "react";

/*
 * Where focus goes when a dialog closes.
 *
 * Base UI remembers the focused element in a layout effect. React focuses an `autoFocus` field
 * before that effect runs, so Base UI remembers a field inside the dialog, and closing it leaves
 * focus on `<body>`. `OpenerProbe` reads the opener earlier, in an insertion effect of the commit
 * that mounts the popup.
 */

/** Who opened each popup, nearest first. */
const openersOf = new WeakMap<Element, HTMLElement[]>();

/** The focused element, then whoever opened the layer it sits in (a menu row, another dialog). */
function currentOpeners(): HTMLElement[] {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return [];
  // A menu row goes away with its menu, so only the menu's button can take focus back.
  const openers = active.closest('[role="menu"]') === null ? [active] : [];
  for (let node: Element | null = active; node !== null; node = node.parentElement) {
    openers.push(...(openersOf.get(node) ?? []));
    // A menu is labelled by the button that opened it.
    if (node.getAttribute("role") === "menu") {
      const trigger = document.getElementById(node.getAttribute("aria-labelledby") ?? "");
      if (trigger !== null) openers.push(trigger);
    }
  }
  return openers;
}

function OpenerProbe({ onOpeners }: { onOpeners(openers: HTMLElement[]): void }) {
  React.useInsertionEffect(() => {
    onOpeners(currentOpeners());
    // Only the mount matters: later renders happen with focus already inside.
  }, []);
  return null;
}

type FinalFocus = () => HTMLElement | boolean;

/** Spread `popupProps` on the popup, after the caller's own ref, and render `probe` inside it. */
export function useDialogFocus(callerRef?: React.Ref<HTMLElement>): {
  popupProps: { ref: React.RefCallback<HTMLElement>; finalFocus: FinalFocus };
  probe: React.ReactNode;
} {
  const popup = React.useRef<HTMLElement | null>(null);
  const openers = React.useRef<HTMLElement[]>([]);

  const ref = React.useCallback(
    (element: HTMLElement | null) => {
      if (element !== null) {
        popup.current = element;
        openersOf.set(element, openers.current);
      }
      if (typeof callerRef === "function") return callerRef(element);
      if (callerRef != null) callerRef.current = element;
    },
    [callerRef],
  );

  const finalFocus = React.useCallback((): HTMLElement | boolean => {
    const active = document.activeElement;
    const free = active === null || active === document.body;
    // The action that closed the dialog already moved focus (a new dialog, the editor): keep it.
    if (!free && popup.current?.contains(active) !== true) return false;
    const inside = (element: HTMLElement) => popup.current?.contains(element) === true;
    return openers.current.find((element) => element.isConnected && !inside(element)) ?? true;
  }, []);

  return {
    popupProps: { ref, finalFocus },
    probe: <OpenerProbe onOpeners={(found) => (openers.current = found)} />,
  };
}
