"use client";

import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { DayPicker, type DayButtonProps } from "react-day-picker";
import { radii } from "@rumik/tokens/radii.stylex";
import { fieldStyles } from "../ui/field-control";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { useUiCopy, useUiLocale } from "../../lib/copy/context";
import { addDays, parseIsoDay, toIsoDay, weekStartOf, type WeekDay } from "../../lib/date-iso";

const styles = stylex.create({
  // The trigger. `field` is a bordered control like an input; `chip` is borderless and tints on hover.
  trigger: {
    alignItems: "center",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: { ":disabled": "default", default: "pointer" },
    display: "inline-flex",
    fontFamily: "inherit",
    gap: "6px",
    opacity: { ":disabled": 0.5, default: 1 },
    outline: "none",
    whiteSpace: "nowrap",
  },
  // On top of the shared field look.
  triggerField: { height: "32px", paddingInline: "10px" },
  triggerChip: {
    backgroundColor: { ":focus-visible": v5.hov, ":hover": v5.hov, default: "transparent" },
    borderColor: { ":focus-visible": v5.ink3, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    fontSize: typeScale.label,
    height: "26px",
    paddingInline: "8px",
  },
  empty: { color: v5.ink3 },
  icon: { color: v5.ink3, flexShrink: 0, height: "14px", width: "14px" },

  // The popup body.
  panel: { display: "flex", flexDirection: "column", gap: "8px", padding: "4px" },
  presets: { display: "flex", flexWrap: "wrap", gap: "4px" },
  preset: {
    backgroundColor: { ":hover:not(:disabled)": v5.hov, default: v5.chip },
    borderColor: { ":focus-visible": v5.ink3, default: v5.line },
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: { ":disabled": v5.ink3, default: v5.ink2 },
    cursor: { ":disabled": "default", default: "pointer" },
    fontFamily: "inherit",
    fontSize: typeScale.small,
    height: "26px",
    outline: "none",
    paddingInline: "9px",
  },

  // react-day-picker's parts. It takes class names, and StyleX turns each style into one.
  months: { position: "relative" },
  month: { display: "flex", flexDirection: "column", gap: "4px" },
  nav: {
    alignItems: "center",
    display: "flex",
    gap: "2px",
    height: "28px",
    insetInlineEnd: 0,
    position: "absolute",
    top: 0,
  },
  navButton: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: { ":focus-visible": v5.ink3, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    height: "28px",
    justifyContent: "center",
    outline: "none",
    padding: 0,
    width: "28px",
  },
  caption: { alignItems: "center", display: "flex", height: "28px", paddingInline: "4px" },
  captionLabel: { color: v5.ink, fontSize: typeScale.ui, fontWeight: 600 },
  grid: { borderCollapse: "collapse", borderSpacing: 0 },
  weekdays: { display: "flex" },
  weekday: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    fontWeight: 400,
    height: "22px",
    justifyContent: "center",
    letterSpacing: ".04em",
    textTransform: "uppercase",
    width: "32px",
  },
  week: { display: "flex" },
  day: { height: "32px", padding: 0, textAlign: "center", width: "32px" },
  dayButton: {
    alignItems: "center",
    borderColor: { ":focus-visible": v5.ink3, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.small,
    height: "32px",
    justifyContent: "center",
    outline: "none",
    padding: 0,
    width: "32px",
  },
  dayIdle: {
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    color: v5.ink,
  },
  dayOutside: { color: v5.ink3 },
  dayToday: { backgroundColor: v5.chip, boxShadow: `inset 0 0 0 1px ${v5.line2}`, fontWeight: 600 },
  daySelected: {
    backgroundColor: v5Accent.acc,
    color: v5.ctaInk,
    fontWeight: 600,
  },
  dayDisabled: { color: v5.ink3, cursor: "default", opacity: 0.4 },
});

const cn = (...parts: (StyleXStyles | false | null | undefined)[]) =>
  stylex.props(...parts).className ?? "";

export type DatePickerProps = {
  /** The chosen day as `YYYY-MM-DD`, or `null` for none. */
  value: string | null;
  /** A day as `YYYY-MM-DD`, or `null` when the member clears it. Never called with a partial date. */
  onChange(value: string | null): void;
  /** The accessible name of the trigger, for example `Due date`. */
  label: string;
  /** Shown on the trigger while no day is chosen. Defaults to `No date`. */
  placeholder?: string;
  disabled?: boolean;
  /** `field` (default) is a bordered control; `chip` is a borderless property button. */
  variant?: "field" | "chip";
  /** Days before this one (`YYYY-MM-DD`) cannot be picked, and a preset that lands there is disabled. */
  min?: string;
  /** Days after this one (`YYYY-MM-DD`) cannot be picked, and a preset that lands there is disabled. */
  max?: string;
  /** A BCP 47 tag for month, weekday and trigger text and the first day of the week. Defaults to the browser's. */
  locale?: string;
  /** Overrides the locale's first day of the week (0 is Sunday). */
  weekStartsOn?: WeekDay;
  /** Where "today" is, for the Today preset and the highlighted day. Defaults to the clock; tests pass a fixed date. */
  today?: Date;
  /** Extra styles for the trigger button. */
  style?: StyleXStyles;
  id?: string;
  /** Fires when the popup opens or closes. */
  onOpenChange?(open: boolean): void;
  /** Controlled open state; a caller that mounts the picker open also closes it on false. */
  open?: boolean;
  /**
   * The element the popup anchors to, for a picker opened from a menu without a trigger: an
   * element or a resolver read when the popup positions, so a row that moves stays anchored.
   */
  anchor?: Element | null | (() => Element | null);
  /** Draws the popup without a trigger button. */
  hideTrigger?: boolean;
};

const PRESETS = [
  { key: "today", label: "today", days: 0 },
  { key: "tomorrow", label: "tomorrow", days: 1 },
  { key: "next-week", label: "nextWeek", days: 7 },
] as const;

/**
 * A date field without the native popup: a trigger button that opens a `Popover` holding presets
 * (Today, Tomorrow, Next week, Clear) above a month grid from `react-day-picker`. The grid is
 * keyboard-driven: arrow keys move by day and week, Page Up and Down by month, Home and End to the
 * week's edges, Enter picks, Escape closes. Picking a day or a preset calls `onChange` and closes.
 *
 * "Next week" is seven days from today, the same weekday.
 */
export function DatePicker({
  value,
  onChange,
  label,
  placeholder,
  disabled = false,
  variant = "field",
  min,
  max,
  locale,
  weekStartsOn,
  today,
  style,
  id,
  onOpenChange,
  open: openProp,
  anchor,
  hideTrigger = false,
}: DatePickerProps) {
  const fallbackId = useId();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(openProp ?? false);
  const open = openProp ?? uncontrolledOpen;
  const copy = useUiCopy().issues.dates;
  const uiLocale = useUiLocale();
  const tag =
    locale ?? uiLocale ?? (typeof navigator === "undefined" ? undefined : navigator.language);
  const selected = parseIsoDay(value) ?? undefined;
  // "Today" is a day, not a `Date`: the prop is keyed by its ISO text, so a fresh `new Date()` on
  // every render does not look like a change. Without the prop the clock is read when the popup
  // opens and again when a preset is pressed, so a picker left mounted past midnight is not stale.
  const todayProp = today === undefined ? null : toIsoDay(today);
  const [clockDay, setClockDay] = useState(() => toIsoDay(new Date()));
  const dayOf = (iso: string) => parseIsoDay(iso) ?? new Date();
  const base = dayOf(todayProp ?? clockDay);
  const minDay = parseIsoDay(min);
  const maxDay = parseIsoDay(max);
  const [month, setMonth] = useState<Date>(selected ?? base);

  const outOfRange = (day: Date) =>
    (minDay !== null && day < minDay) || (maxDay !== null && day > maxDay);

  const setOpenState = (next: boolean) => {
    if (next) {
      // Every opening starts on the chosen day's month, or today's. It is set here, in the same
      // update that mounts the grid, so the grid never mounts on the month last paged to.
      const now = todayProp ?? toIsoDay(new Date());
      setClockDay(now);
      setMonth(parseIsoDay(value) ?? dayOf(now));
    }
    if (openProp === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const pick = (next: string | null) => {
    onChange(next);
    setOpenState(false);
  };
  const pickPreset = (days: number) => {
    const fresh = dayOf(todayProp ?? toIsoDay(new Date()));
    setClockDay(toIsoDay(fresh));
    pick(toIsoDay(addDays(fresh, days)));
  };

  const formatTrigger = (day: Date) =>
    new Intl.DateTimeFormat(tag, {
      day: "numeric",
      month: "short",
      ...(day.getFullYear() === base.getFullYear() ? {} : { year: "numeric" }),
    }).format(day);

  const caption = new Intl.DateTimeFormat(tag, { month: "long", year: "numeric" });
  const weekday = new Intl.DateTimeFormat(tag, { weekday: "short" });

  return (
    <Popover open={open} onOpenChange={setOpenState}>
      {hideTrigger ? null : (
        <PopoverTrigger
          id={id ?? fallbackId}
          disabled={disabled}
          aria-label={label}
          data-slot="date-picker-trigger"
          render={<button type="button" />}
          {...stylex.props(
            styles.trigger,
            ...(variant === "chip"
              ? [styles.triggerChip]
              : [fieldStyles.control, styles.triggerField]),
            style,
          )}
        >
          <CalendarIcon aria-hidden="true" {...stylex.props(styles.icon)} />
          <span {...stylex.props(selected === undefined && styles.empty)}>
            {selected === undefined ? (placeholder ?? copy.noDate) : formatTrigger(selected)}
          </span>
        </PopoverTrigger>
      )}
      {/* Focus goes to the chosen day (`DayPicker autoFocus`), not Base UI's first tabbable, which
          would take it one frame later and leave the arrow keys on a preset. It still returns to
          the trigger on close. */}
      <PopoverContent
        align="start"
        aria-label={label}
        initialFocus={false}
        {...(anchor == null ? {} : { anchor })}
      >
        <div {...stylex.props(styles.panel)}>
          <div role="group" aria-label={copy.quickPicks} {...stylex.props(styles.presets)}>
            {PRESETS.map((preset) => {
              const day = addDays(base, preset.days);
              return (
                <button
                  key={preset.key}
                  type="button"
                  disabled={outOfRange(day)}
                  onClick={() => pickPreset(preset.days)}
                  {...stylex.props(styles.preset)}
                >
                  {copy[preset.label]}
                </button>
              );
            })}
            <button
              type="button"
              disabled={value === null}
              onClick={() => pick(null)}
              {...stylex.props(styles.preset)}
            >
              {copy.clear}
            </button>
          </div>
          <DayPicker
            mode="single"
            required={false}
            autoFocus
            selected={selected}
            onSelect={(day) => {
              // Pressing the chosen day again hands back `undefined` (the grid would deselect);
              // here it confirms the value and closes, as a native date field would.
              if (day === undefined) setOpenState(false);
              else pick(toIsoDay(day));
            }}
            month={month}
            onMonthChange={setMonth}
            today={base}
            weekStartsOn={weekStartsOn ?? weekStartOf(tag)}
            showOutsideDays
            fixedWeeks
            disabled={[
              ...(minDay === null ? [] : [{ before: minDay }]),
              ...(maxDay === null ? [] : [{ after: maxDay }]),
            ]}
            formatters={{
              formatCaption: (date) => caption.format(date),
              formatWeekdayName: (date) => weekday.format(date),
            }}
            classNames={{
              months: cn(styles.months),
              month: cn(styles.month),
              nav: cn(styles.nav),
              button_previous: cn(styles.navButton),
              button_next: cn(styles.navButton),
              month_caption: cn(styles.caption),
              caption_label: cn(styles.captionLabel),
              month_grid: cn(styles.grid),
              weekdays: cn(styles.weekdays),
              weekday: cn(styles.weekday),
              week: cn(styles.week),
              day: cn(styles.day),
            }}
            components={{
              Chevron: ({ orientation }) =>
                orientation === "left" ? (
                  <ChevronLeftIcon aria-hidden="true" width={16} height={16} />
                ) : (
                  <ChevronRightIcon aria-hidden="true" width={16} height={16} />
                ),
              DayButton,
            }}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** One day of the grid. It takes its look from the day's modifiers, because StyleX has no descendant selectors. */
function DayButton({ day: _day, modifiers, className: _className, ...props }: DayButtonProps) {
  const ref = useRef<HTMLButtonElement>(null);
  // The grid moves focus by setting `modifiers.focused`; the button has to take it.
  useEffect(() => {
    if (modifiers.focused) ref.current?.focus();
  }, [modifiers.focused]);
  return (
    <button
      ref={ref}
      {...props}
      {...stylex.props(
        styles.dayButton,
        modifiers.selected
          ? styles.daySelected
          : [
              styles.dayIdle,
              modifiers.outside && styles.dayOutside,
              modifiers.today && styles.dayToday,
            ],
        modifiers.disabled && styles.dayDisabled,
      )}
    />
  );
}
