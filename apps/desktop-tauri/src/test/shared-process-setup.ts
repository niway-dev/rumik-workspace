import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "vitest";

// Only for the files that share a process (`shared-process` in vitest.config.ts). Testing Library and
// user-event register their own cleanup when they are first loaded, and here they are loaded once:
// from the second file on, the screen and the clipboard of one test would reach the next.
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  cleanup();
  // `userEvent.setup()` installs a new, empty clipboard when there is none.
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  localStorage.clear();
});

// jsdom's selector engine (nwsapi) remembers every element it has matched against `:nth-child` and
// never lets go, and the document now outlives the file: about 100 MB more after three screens.
// jsdom creates the engine again when it is next needed.
afterAll(() => {
  const impl = Object.getOwnPropertySymbols(document).find((key) => key.description === "impl");
  if (impl === undefined) return;
  const internals = (document as unknown as Record<symbol, Record<string, unknown>>)[impl];
  if (internals === undefined) return;
  internals._nwsapi = undefined;
  internals._nwsapiDontThrow = undefined;
});
