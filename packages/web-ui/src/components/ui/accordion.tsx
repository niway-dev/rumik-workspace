"use client";

import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion";
import * as stylex from "@stylexjs/stylex";
import { motion } from "@rumik/tokens/motion.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { ChevronDownIcon } from "lucide-react";

import { colors } from "@/lib/tokens.stylex";
import { customClassName } from "@/lib/utils.stylex";

const accordionDown = stylex.keyframes({
  from: { height: 0 },
  to: { height: "var(--accordion-panel-height)" },
});

const accordionUp = stylex.keyframes({
  from: { height: "var(--accordion-panel-height)" },
  to: { height: 0 },
});

const styles = stylex.create({
  contentBody: {
    color: v5.ink2,
    height: "var(--accordion-panel-height)",
    lineHeight: 1.55,
    paddingBottom: "14px",
    paddingInline: "14px",
    paddingTop: 0,
  },
  header: {
    display: "flex",
    margin: 0,
  },
  icon: {
    color: v5.ink3,
    flexShrink: 0,
    height: "13px",
    marginLeft: "auto",
    pointerEvents: "none",
    transitionDuration: {
      default: "150ms",
      [motion.reducedMotion]: "0s",
    },
    transitionProperty: "transform",
    width: "13px",
  },
  iconOpen: {
    transform: "rotate(180deg)",
  },
  item: {
    ":not(:last-child)": {
      borderBottomColor: v5.line,
      borderBottomStyle: "solid",
      borderBottomWidth: "1px",
    },
  },
  link: {
    color: {
      ":hover": colors.foreground,
      default: "inherit",
    },
    textDecorationLine: "underline",
    textUnderlineOffset: "3px",
  },
  panel: {
    fontSize: typeScale.ui,
    overflow: "hidden",
  },
  panelClosed: {
    animationDuration: "0.2s",
    animationName: accordionUp,
    animationTimingFunction: "ease-out",
  },
  panelOpen: {
    animationDuration: "0.2s",
    animationName: accordionDown,
    animationTimingFunction: "ease-out",
  },
  paragraph: {
    marginBottom: {
      ":not(:last-child)": "1rem",
      default: null,
    },
  },
  root: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
  },
  trigger: {
    alignItems: "center",
    backgroundColor: {
      ":hover": v5.hov,
      default: "transparent",
    },
    borderStyle: "none",
    borderWidth: 0,
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flex: 1,
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    fontWeight: 500,
    gap: "10px",
    justifyContent: "space-between",
    lineHeight: typeScale.uiLine,
    minHeight: "42px",
    outlineColor: v5Accent.acc,
    outlineOffset: "-2px",
    outlineStyle: {
      ":focus-visible": "solid",
      default: "none",
    },
    outlineWidth: "2px",
    paddingBlock: "8px",
    paddingInline: "14px",
    position: "relative",
    textAlign: "left",
  },
  triggerDisabled: {
    opacity: 0.5,
    pointerEvents: "none",
  },
});

export type AccordionProps = Omit<AccordionPrimitive.Root.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const Accordion = ({ className, style, ...props }: AccordionProps) => (
  <AccordionPrimitive.Root
    data-slot="accordion"
    {...props}
    {...stylex.props(styles.root, customClassName(className), style)}
  />
);

export type AccordionItemProps = Omit<AccordionPrimitive.Item.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const AccordionItem = ({ className, style, ...props }: AccordionItemProps) => (
  <AccordionPrimitive.Item
    data-slot="accordion-item"
    {...props}
    {...stylex.props(styles.item, customClassName(className), style)}
  />
);

export type AccordionTriggerProps = Omit<AccordionPrimitive.Trigger.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const AccordionTrigger = ({ className, children, style, ...props }: AccordionTriggerProps) => (
  <AccordionPrimitive.Header {...stylex.props(styles.header)}>
    <AccordionPrimitive.Trigger
      data-slot="accordion-trigger"
      render={(renderProps, state) => (
        <button
          type="button"
          {...renderProps}
          {...stylex.props(
            styles.trigger,
            state.disabled && styles.triggerDisabled,
            customClassName(className),
            style,
          )}
        >
          {children}
          <ChevronDownIcon
            data-slot="accordion-trigger-icon"
            {...stylex.props(styles.icon, state.open && styles.iconOpen)}
          />
        </button>
      )}
      {...props}
    />
  </AccordionPrimitive.Header>
);

export type AccordionContentProps = Omit<AccordionPrimitive.Panel.Props, "style"> & {
  className?: string;
  style?: StyleXStyles;
};

const AccordionContent = ({ className, children, style, ...props }: AccordionContentProps) => (
  <AccordionPrimitive.Panel
    data-slot="accordion-content"
    className={(state) =>
      stylex.props(
        styles.panel,
        state.open ? styles.panelOpen : styles.panelClosed,
        customClassName(className),
        style,
      ).className
    }
    {...props}
  >
    <div {...stylex.props(styles.contentBody)}>{children}</div>
  </AccordionPrimitive.Panel>
);

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent, styles as accordionStyles };
