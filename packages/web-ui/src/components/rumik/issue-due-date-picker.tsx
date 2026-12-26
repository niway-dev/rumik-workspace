import type { IsoWeekday } from "@rumik/domain/views";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useUiCopy } from "../../lib/copy/context";
import { parseIsoDay, type WeekDay } from "../../lib/date-iso";
import { DatePicker } from "./date-picker";
import { dueDatePatch, type IssueDueDatePatch } from "./issue-property-menu";
import { issueElement } from "./issues-screen-layout";

export type IssueDueDatePickerProps = {
  issueId: string;
  dueDate: string | null;
  startDate: string | null;
  /** The viewer's local day as `YYYY-MM-DD`, as the date picker reads it. */
  today: string;
  /** The viewer's week start: 1 Monday to 7 Sunday. */
  weekStartsOn: IsoWeekday;
  /** The app's date locale (`useUiLocale`), when it is not English. */
  locale?: string;
  onChange(patch: IssueDueDatePatch): void;
  onClose(): void;
};

/**
 * The issue's due date picker opened from a menu. Its anchor and focus target are read from the
 * live DOM, so a sync that moves the row to another group keeps the popup on the row; a picker
 * whose issue leaves the screen closes the owning state instead of reopening later.
 */
export function IssueDueDatePicker({
  issueId,
  dueDate,
  startDate,
  today,
  weekStartsOn,
  locale,
  onChange,
  onClose,
}: IssueDueDatePickerProps) {
  const copy = useUiCopy().issues.dates;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const anchor = () => issueElement(document.body, issueId);

  useLayoutEffect(() => {
    if (anchor() === null) closeRef.current();
  }, [issueId]);

  useEffect(() => {
    const observer = new MutationObserver(() => {
      if (anchor() === null) closeRef.current();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [issueId]);

  const todayDate = parseIsoDay(today);
  if (todayDate === null) return null;
  return (
    <DatePicker
      key={issueId}
      open
      hideTrigger
      anchor={anchor}
      label={copy.dueDate}
      value={dueDate}
      locale={locale}
      weekStartsOn={(weekStartsOn % 7) as WeekDay}
      today={todayDate}
      onChange={(next) => {
        if (next === null) {
          if (dueDate === null) return;
          onChange({ dueDate: null });
          return;
        }
        const patch = dueDatePatch({ dueDate, startDate }, next);
        if (patch !== null) onChange(patch);
      }}
      onOpenChange={(open) => {
        if (open) return;
        const target = anchor();
        closeRef.current();
        target?.focus();
      }}
    />
  );
}
