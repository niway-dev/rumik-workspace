import { isTextEntry } from "@rumik/web-ui";

function isOnSelectedText(target: EventTarget | null, selection: Selection | null): boolean {
  if (!(target instanceof Element) || selection === null || selection.isCollapsed) return false;
  if (selection.toString().trim() === "") return false;
  const texts = [...target.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE);
  return texts.some((text) =>
    Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index)).some(
      (range) => range.intersectsNode(text),
    ),
  );
}

export function keepsNativeMenu(target: EventTarget | null, selection: Selection | null): boolean {
  return isTextEntry(target) || isOnSelectedText(target, selection);
}

/**
 * Suppresses the webview's own menu (Reload, Inspect Element) in release builds. See
 * docs/features/desktop-tauri.md.
 */
export function guardNativeContextMenu({
  dev,
  root,
}: {
  dev: boolean;
  root: Document;
}): () => void {
  if (dev) return () => {};
  const onContextMenu = (event: Event) => {
    if (!keepsNativeMenu(event.target, root.getSelection())) event.preventDefault();
  };
  root.addEventListener("contextmenu", onContextMenu);
  return () => root.removeEventListener("contextmenu", onContextMenu);
}
