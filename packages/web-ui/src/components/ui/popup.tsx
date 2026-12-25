"use client";

/*
 * What every floating primitive shares: the surface, the option row, the scrim and the layer it
 * draws on.
 *
 * Layers: a popover, menu or select normally sits on `layers.popover`, below `layers.dialog`. One
 * opened inside a dialog takes the dialog's layer instead and wins by portal order, because its
 * portal is appended after the dialog's. Dialog and sheet content say so with `DialogLayer`.
 */

import { layers } from "@rumik/tokens/layers.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import * as stylex from "@stylexjs/stylex";
import { createContext, useContext, type ReactNode } from "react";

const popupStyles = stylex.create({
  dialogShape: {
    borderRadius: radii.dialog,
  },
  layerDialog: {
    zIndex: layers.dialog,
  },
  layerPopover: {
    zIndex: layers.popover,
  },
  menuShape: {
    borderRadius: radii.menu,
  },
  option: {
    alignItems: "center",
    borderRadius: radii.chip,
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "default",
    display: "flex",
    fontSize: typeScale.ui,
    gap: "10px",
    lineHeight: "1.25rem",
    minHeight: "30px",
    outline: "none",
    paddingBlock: "4px",
    paddingInline: "8px",
    position: "relative",
    userSelect: "none",
  },
  optionDisabled: {
    color: v5.ink3,
    cursor: "not-allowed",
    pointerEvents: "none",
  },
  optionHighlighted: {
    backgroundColor: v5.hov,
  },
  optionLabel: {
    color: v5.ink3,
    fontSize: typeScale.small,
    fontWeight: 400,
    paddingBlock: "6px",
    paddingInline: "8px",
  },
  overlay: {
    WebkitBackdropFilter: "blur(4px)",
    backdropFilter: "blur(4px)",
    backgroundColor: v5.scrim,
    inset: 0,
    isolation: "isolate",
    position: "fixed",
    zIndex: layers.dialog,
  },
  // Inside a list padded by 5px the line runs the full width of the popup.
  separator: {
    backgroundColor: v5.line,
    height: "1px",
    marginBlock: "4px",
    marginInline: "-5px",
  },
  surface: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: `${v5.sheen}, ${v5.shadow}`,
    boxSizing: "border-box",
    color: v5.ink,
    outline: "none",
  },
});

const InDialogContext = createContext(false);

/** Wraps the content of a dialog or sheet, so the popups opened from it draw above it. */
const DialogLayer = ({ children }: { children: ReactNode }) => (
  <InDialogContext.Provider value>{children}</InDialogContext.Provider>
);

/** The layer style for the positioner of a menu, popover, select or combobox. */
const usePopupLayer = () =>
  useContext(InDialogContext) ? popupStyles.layerDialog : popupStyles.layerPopover;

export { DialogLayer, popupStyles, usePopupLayer };
