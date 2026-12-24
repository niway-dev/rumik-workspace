import { fireEvent, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";
import { expectNoAxeViolations } from "./axe";

/**
 * The keyboard contract of everything that opens over a screen: dialogs, drawers, popovers, menus
 * and inline confirmations. `scripts/check-overlay-contracts.ts` (in `bun run verify`) fails when a
 * file draws an overlay and no test names it in `source`.
 */
export type OverlayContract = {
  /** Repository path of the file that draws the overlay. */
  source: string;
  /** The control that opens it. Read again after closing: an inline confirm replaces its trigger. */
  trigger: () => HTMLElement;
  /** The open overlay, or `null` while it is closed. */
  overlay: () => HTMLElement | null;
  /** How it opens; the default presses Enter on the focused trigger, so a mouse-only one fails. */
  open?: (user: UserEvent) => Promise<void> | void;
  /** Tab must not leave it. */
  modal?: boolean;
  /** A list under a text field: focus stays in the field, which drives the list. */
  typesInTrigger?: boolean;
  /** It steps aside while an input method composes, and returns when the composition ends. */
  hidesWhileComposing?: boolean;
  /** Where focus lands after Escape, when that is not the trigger. */
  returnsTo?: () => HTMLElement;
  user?: UserEvent;
};

/** Opens the overlay from the keyboard, checks it and closes it with Escape. */
export async function expectOverlayContract({
  source,
  trigger,
  overlay,
  open,
  modal = false,
  typesInTrigger = false,
  hidesWhileComposing = false,
  returnsTo = trigger,
  user = userEvent.setup(),
}: OverlayContract): Promise<void> {
  expect(overlay(), `${source}: closed at the start`).toBeNull();

  trigger().focus();
  if (open === undefined) await user.keyboard("{Enter}");
  else await open(user);

  await waitFor(() => expect(overlay(), `${source}: opens from the keyboard`).not.toBeNull());
  const holdsFocus = () =>
    (typesInTrigger ? trigger() : overlay())?.contains(document.activeElement) === true;
  await waitFor(() => expect(holdsFocus(), `${source}: focus moves in on open`).toBe(true));
  await expectNoAxeViolations(overlay()!, source);

  if (modal) {
    for (let step = 0; step < 12; step += 1) {
      await user.tab({ shift: step >= 8 });
      await waitFor(() => expect(holdsFocus(), `${source}: Tab stays inside`).toBe(true));
    }
  }

  // An Escape that cancels an input method's composition belongs to the input.
  const composing = document.activeElement ?? document.body;
  fireEvent.compositionStart(composing);
  fireEvent.keyDown(composing, { key: "Escape", code: "Escape", keyCode: 229, isComposing: true });
  if (!hidesWhileComposing) {
    expect(overlay(), `${source}: a composition Escape does not close it`).not.toBeNull();
  }
  fireEvent.compositionEnd(composing);
  await new Promise((resolve) => setTimeout(resolve, 10));

  await waitFor(() => expect(overlay(), `${source}: open after composing`).not.toBeNull());

  await user.keyboard("{Escape}");
  await waitFor(() => expect(overlay(), `${source}: Escape closes it`).toBeNull());
  await waitFor(() =>
    expect(document.activeElement, `${source}: focus returns on close`).toBe(returnsTo()),
  );
}
