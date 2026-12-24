import {
  useInsertionEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";

type KeyEvent = Pick<KeyboardEvent, "key" | "isComposing" | "keyCode">;

/**
 * An Escape the app may act on. One pressed while an input method composes text (Japanese,
 * Chinese, dead keys) cancels the composition and belongs to the input; WebKit sends it after the
 * composition ended, with only the `229` key code to tell it apart.
 */
export function isPlainEscape(event: KeyEvent | { key: string; nativeEvent: KeyEvent }): boolean {
  const native = "nativeEvent" in event ? event.nativeEvent : event;
  return native.key === "Escape" && !native.isComposing && native.keyCode !== 229;
}

const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

export type KeyboardLayerOptions = {
  open: boolean;
  /** Closes the layer. In a confirmation it must mean Cancel. */
  onEscape(): void;
  /**
   * Where focus goes on close when the opener no longer exists: the layer replaced it, or it sat
   * in a menu that closed. Read after the closed screen is drawn.
   */
  returnFocus?(): HTMLElement | null | undefined;
};

/**
 * The keyboard behavior of a layer drawn in place, where a Base UI popup does not fit: focus moves
 * in on open (to `[data-layer-focus]`, else to the first control), Escape closes only this layer,
 * and focus returns on close. Everything else uses the `ui/` dialogs, popovers and menus.
 */
export function useKeyboardLayer<T extends HTMLElement>({
  open,
  onEscape,
  returnFocus,
}: KeyboardLayerOptions): {
  ref: RefObject<T | null>;
  onKeyDown(event: ReactKeyboardEvent<T>): void;
} {
  const ref = useRef<T | null>(null);
  const opener = useRef<Element | null>(null);
  const returnTo = useRef(returnFocus);
  returnTo.current = returnFocus;

  // Before `autoFocus` moves focus, which a layout effect would be too late for.
  useInsertionEffect(() => {
    if (open) opener.current = document.activeElement;
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const layer = ref.current;
    if (layer !== null && !layer.contains(document.activeElement)) {
      const target =
        layer.querySelector<HTMLElement>("[data-layer-focus]") ??
        layer.querySelector<HTMLElement>(FOCUSABLE) ??
        layer;
      target.focus();
    }
    return () => {
      // After the commit: a trigger the layer replaced is drawn again by then.
      queueMicrotask(() => {
        // Focus that went somewhere on purpose stays there.
        if (document.activeElement !== null && document.activeElement !== document.body) return;
        const from = opener.current;
        const alive = from !== null && from !== document.body && from.isConnected;
        const target = alive ? from : returnTo.current?.();
        if (target instanceof HTMLElement) target.focus();
      });
    };
  }, [open]);

  return {
    ref,
    onKeyDown: (event) => {
      if (event.defaultPrevented || !isPlainEscape(event)) return;
      // A menu opened from the layer is drawn elsewhere, but its keys bubble here through React.
      if (!event.currentTarget.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    },
  };
}
