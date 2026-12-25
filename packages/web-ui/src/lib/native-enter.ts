import type { KeyboardEvent } from "react";

type BaseUiKeyboardEvent = KeyboardEvent<HTMLElement> & { preventBaseUIHandler(): void };

/**
 * Makes Enter on a Base UI checkbox or switch act as it does on a native checkbox: it does not
 * toggle, and inside a form it presses the form's submit button.
 */
export function submitOnEnter(event: BaseUiKeyboardEvent) {
  if (event.key !== "Enter") return;
  event.preventDefault();
  event.preventBaseUIHandler();
  event.currentTarget
    .closest("form")
    ?.querySelector<HTMLElement>(
      'button:not([type]), button[type="submit"], input[type="submit"], input[type="image"]',
    )
    ?.click();
}
