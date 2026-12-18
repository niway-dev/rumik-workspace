/** Where a popup anchored to the caret goes so it stays on screen. Pure: sizes in, a box out. */

export type PopupAnchor = { left: number; top: number; bottom: number };
export type PopupSize = { width: number; height: number };
export type PopupViewport = { width: number; height: number };

export type PopupPlacement = {
  left: number;
  top: number;
  /** The popup sits below the caret line, or flipped above it. */
  side: "below" | "above";
  /** The room on that side. The popup scrolls inside it when its content is taller. */
  maxHeight: number;
};

export type PopupPositionOptions = {
  /** Space kept free at every viewport edge. Default 8. */
  margin?: number;
  /** Space between the caret line and the popup. Default 6. */
  gap?: number;
};

/**
 * Below the caret when it fits, above when it does not and above has more room, otherwise the
 * bigger side with a reduced height. Horizontally the popup is clamped inside the viewport, so a
 * caret near the right edge shifts it left instead of cutting it off.
 */
export function computePopupPlacement(
  anchor: PopupAnchor,
  size: PopupSize,
  viewport: PopupViewport,
  options: PopupPositionOptions = {},
): PopupPlacement {
  const margin = options.margin ?? 8;
  const gap = options.gap ?? 6;
  const roomBelow = Math.max(0, viewport.height - anchor.bottom - gap - margin);
  const roomAbove = Math.max(0, anchor.top - gap - margin);
  const side = size.height <= roomBelow || roomBelow >= roomAbove ? "below" : "above";
  const room = side === "below" ? roomBelow : roomAbove;
  const height = Math.min(size.height, room);
  const top = side === "below" ? anchor.bottom + gap : anchor.top - gap - height;
  const maxLeft = Math.max(margin, viewport.width - size.width - margin);
  const left = Math.min(Math.max(anchor.left, margin), maxLeft);
  return { left, top, side, maxHeight: room };
}
