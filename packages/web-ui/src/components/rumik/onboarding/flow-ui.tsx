import * as stylex from "@stylexjs/stylex";
import type { ChangeEvent, ReactNode } from "react";
import { motion } from "@rumik/tokens/motion.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

import { fieldStyles } from "../../ui/field-control";
import { Input } from "../../ui/input";

/*
 * The small parts the first-run flow is built from, styled after the design system's field, chip,
 * key cap and note. They read the v5 tokens, so Paper and Obsidian both work.
 */

const reduced = motion.reducedMotion;

const enter = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(8px)" },
});

export const ui = stylex.create({
  cap: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
  },
  help: { color: v5.ink3, fontSize: typeScale.small, lineHeight: 1.5 },
  label: { color: v5.ink, fontSize: typeScale.label, fontWeight: 500 },
  mono: { fontFamily: v5.fontMono, fontVariantNumeric: "tabular-nums" },
  chip: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "inline-flex",
    fontSize: typeScale.small,
    gap: "5px",
    height: "22px",
    paddingInline: "7px",
    whiteSpace: "nowrap",
  },
  kbd: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    height: "20px",
    justifyContent: "center",
    minWidth: "20px",
    paddingInline: "6px",
    whiteSpace: "nowrap",
  },
  code: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: "0.9em",
    overflowWrap: "anywhere",
    paddingBlock: "1px",
    paddingInline: "5px",
  },
  note: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "flex",
    fontSize: typeScale.label,
    gap: "10px",
    lineHeight: 1.55,
    paddingBlock: "12px",
    paddingInline: "14px",
  },
  stack: { display: "flex", flexDirection: "column", gap: "16px" },
  field: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  row: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  keys: { gap: "4px" },
  enter: {
    animationDuration: "0.42s",
    animationFillMode: "backwards",
    animationName: { default: enter, [reduced]: "none" },
    animationTimingFunction: "cubic-bezier(0.2, 0.7, 0.2, 1)",
  },
  enterLate: { animationDelay: "0.12s" },
  teamMark: {
    alignItems: "center",
    backgroundColor: v5Accent.accSoft,
    borderRadius: radii.chip,
    color: v5Accent.acc,
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "8.5px",
    fontWeight: 500,
    height: "18px",
    justifyContent: "center",
    width: "18px",
  },
  avatar: {
    alignItems: "center",
    backgroundColor: v5.hov,
    borderColor: v5.line,
    borderRadius: "50%",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "8px",
    height: "18px",
    justifyContent: "center",
    width: "18px",
  },
  liveDot: {
    backgroundColor: v5.live,
    borderRadius: "50%",
    flexShrink: 0,
    height: "6px",
    width: "6px",
  },
});

// A field with a fixed prefix, or a native select: one box drawn like the shared field, which
// lights up when the control inside it has focus. A plain text field is the shared `Input`.
const field = stylex.create({
  box: {
    alignItems: "center",
    borderColor: { default: v5.line2, ":hover": v5.ink3, ":focus-within": v5Accent.acc },
    boxShadow: { default: "none", ":focus-within": `0 0 0 3px ${v5Accent.accSoft}` },
    display: "flex",
    gap: "8px",
    height: { default: "36px", "@media (max-width: 760px)": "44px" },
    paddingInline: "11px",
    width: "100%",
  },
  // The flow's fields are a step taller than the shared one.
  tall: { height: { default: "36px", "@media (max-width: 760px)": "44px" } },
  mono: { fontFamily: v5.fontMono, fontVariantNumeric: "tabular-nums" },
  invalid: { borderColor: v5.danger },
  disabled: { opacity: 0.6 },
  input: {
    backgroundColor: "transparent",
    borderWidth: 0,
    color: "inherit",
    flexGrow: 1,
    font: "inherit",
    height: "100%",
    minWidth: 0,
    outline: "none",
    padding: 0,
    "::placeholder": { color: v5.ink3, opacity: 1 },
  },
  upper: { letterSpacing: "0.06em", textTransform: "uppercase" },
  prefix: { color: v5.ink3, whiteSpace: "nowrap" },
  error: { color: v5.danger, fontSize: typeScale.small, lineHeight: 1.5 },
});

export type TextFieldProps = {
  id: string;
  label?: string;
  value: string;
  onChange: (value: string) => void;
  /** Text shown before the input inside the box, like a URL's fixed start. */
  prefix?: string;
  mono?: boolean;
  upper?: boolean;
  help?: ReactNode;
  error?: string;
  disabled?: boolean;
  placeholder?: string;
  maxLength?: number;
  autoComplete?: string;
  type?: "text" | "email";
  ariaLabel?: string;
  autoFocus?: boolean;
};

/** A labelled 36 px field (44 px on phones) with an optional prefix, help line and inline error. */
export function TextField({
  id,
  label,
  value,
  onChange,
  prefix,
  mono = false,
  upper = false,
  help,
  error,
  disabled = false,
  placeholder,
  maxLength,
  autoComplete,
  type = "text",
  ariaLabel,
  autoFocus,
}: TextFieldProps) {
  const errorId = `${id}-error`;
  const helpId = `${id}-help`;
  const control = {
    id,
    type,
    value,
    placeholder,
    maxLength,
    autoComplete,
    spellCheck: mono ? false : undefined,
    disabled,
    "aria-label": ariaLabel,
    "aria-invalid": error !== undefined || undefined,
    "aria-describedby":
      [error !== undefined ? errorId : null, help !== undefined ? helpId : null]
        .filter(Boolean)
        .join(" ") || undefined,
    // The flow moves focus to each step's first field on purpose: the step is the whole page.
    autoFocus,
    onChange: (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
  };
  return (
    <div {...stylex.props(ui.field)}>
      {label !== undefined && (
        <label htmlFor={id} {...stylex.props(ui.label)}>
          {label}
        </label>
      )}
      {prefix === undefined ? (
        <Input {...control} style={[field.tall, mono && field.mono, upper && field.upper]} />
      ) : (
        <span
          {...stylex.props(
            fieldStyles.control,
            field.box,
            mono && field.mono,
            error !== undefined && field.invalid,
            disabled && field.disabled,
          )}
        >
          <span {...stylex.props(field.prefix)}>{prefix}</span>
          <input {...control} {...stylex.props(field.input, upper && field.upper)} />
        </span>
      )}
      {error !== undefined && (
        <span id={errorId} role="alert" {...stylex.props(field.error)}>
          {error}
        </span>
      )}
      {help !== undefined && (
        <span id={helpId} {...stylex.props(ui.help)}>
          {help}
        </span>
      )}
    </div>
  );
}

/** A native select in the same box as the text fields. */
export function SelectField({
  value,
  onChange,
  ariaLabel,
  disabled,
  options,
}: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  disabled?: boolean;
  options: ReadonlyArray<{ value: string; label: string }>;
}) {
  return (
    <span {...stylex.props(fieldStyles.control, field.box, disabled === true && field.disabled)}>
      <select
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        {...stylex.props(field.input)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </span>
  );
}

const pick = stylex.create({
  base: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line,
    borderRadius: radii.pill,
    borderStyle: "solid",
    borderWidth: "1px",
    color: { default: v5.ink2, ":hover": v5.ink },
    cursor: "pointer",
    display: "inline-flex",
    font: "inherit",
    fontSize: typeScale.label,
    gap: "6px",
    height: "30px",
    paddingInline: "11px",
  },
  on: { backgroundColor: v5Accent.accSoft, borderColor: v5Accent.acc, color: v5.ink },
});

/** A rounded toggle chip, for one-of-many picks like the role. */
export function Pick({
  pressed,
  onClick,
  children,
  ariaLabel,
}: {
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={ariaLabel}
      onClick={onClick}
      {...stylex.props(pick.base, pressed === true && pick.on)}
    >
      {children}
    </button>
  );
}

/** Keys as caps: `["⌘", "K"]` renders two. */
export function Keys({ keys }: { keys: ReadonlyArray<string> }) {
  return (
    <span {...stylex.props(ui.row, ui.keys)}>
      {keys.map((key) => (
        <kbd key={key} {...stylex.props(ui.kbd)}>
          {key}
        </kbd>
      ))}
    </span>
  );
}

/** The 16 px line icons of the prototype, drawn with the current color. */
export function Icon({
  d,
  size = 13,
  strokeWidth = 1.5,
}: {
  d: string;
  size?: number;
  strokeWidth?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0 }}
    >
      <path d={d} />
    </svg>
  );
}

export const ICONS = {
  check: "M3.5 8.5 6.5 11.5 12.5 4.5",
  arrowRight: "M3 8h10 M9 4l4 4-4 4",
  arrowLeft: "M13 8H3 M7 4 3 8l4 4",
  plus: "M8 3v10 M3 8h10",
  close: "M4 4l8 8 M12 4l-8 8",
  info: "M8 14.5a6.5 6.5 0 1 0 0-13a6.5 6.5 0 1 0 0 13z M8 7.5v3.5 M8 5h.01",
  link: "M6.5 9.5l3-3 M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1 M9 11.5l-1 1a2.5 2.5 0 0 1-3.5-3.5l1-1",
  external: "M9 3h4v4 M13 3 7.5 8.5 M11 9.5V13H3V5h3.5",
  agent: "M5 6.5h6v6H5z M8 3.5v3 M6.5 9.5h.01 M9.5 9.5h.01",
  branch: "M5 3v10 M5 9c0-2 6-1 6-4 M11 3v2",
  pr: "M4.5 3.5v9 M11.5 6.5v6 M4.5 5a1.5 1.5 0 1 0 0-3a1.5 1.5 0 1 0 0 3z M11.5 6.5V5a1.5 1.5 0 0 0-1.5-1.5H8",
  draft: "M3 13h3l7-7-3-3-7 7z",
  doc: "M4 2.5h5l3 3v8H4z M9 2.5v3h3",
  folder: "M2 4.5h4l1.5 1.5H14v6.5H2z",
  search: "M7 12a5 5 0 1 0 0-10a5 5 0 1 0 0 10z M14 14l-3.5-3.5",
  users: "M6 3a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z M1.5 13.5c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4",
  circle: "M8 13.5a5.5 5.5 0 1 0 0-11a5.5 5.5 0 1 0 0 11z",
  progress: "M8 13.5a5.5 5.5 0 1 0 0-11a5.5 5.5 0 1 0 0 11z M8 2.5v5.5h5.5",
  replay: "M3 8a5 5 0 1 0 1.5-3.5 M3 3v2.5h2.5",
  upload: "M8 11V3 M5 6l3-3 3 3 M3 13h10",
} as const;
