// Adds the jest-dom matchers (toBeInTheDocument, toBeDisabled, …) to vitest's
// expect for every component test, and keeps them in the tsconfig program (it
// lives under src/) so tsc sees the augmentation too.
import "@testing-library/jest-dom/vitest";

// Vitest runs without globals here, so testing-library cannot register its own cleanup.
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

// `findBy*` and `waitFor` give up after 1 s by default, which a starved CI runner can exceed
// while rendering a screen. They resolve as soon as the element appears, so this costs a passing
// test nothing.
configure({ asyncUtilTimeout: 5_000 });

afterEach(() => cleanup());

// jsdom has no PointerEvent: without it `fireEvent.pointerDown` builds a plain Event and loses the
// coordinates, button and pointer id the board's drag reads.
if (typeof globalThis.PointerEvent === "undefined") {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.isPrimary = init.isPrimary ?? true;
    }
  }
  globalThis.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
}
