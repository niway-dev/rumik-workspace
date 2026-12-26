import type { KeyboardEvent } from "react";

type BaseUiKeyboardEvent = KeyboardEvent<HTMLElement> & { preventBaseUIHandler(): void };

// Why Enter is intercepted: docs/features/web-ui-and-tokens.md, Decisions.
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
