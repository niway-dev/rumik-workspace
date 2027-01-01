import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, vi } from "vitest";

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

// Each file fakes the browser features it needs, and the next one must start without them: otherwise
// it passes here and fails when it runs alone. On `window` only these names are undone, because
// libraries that load once also keep their state there.
const FAKED_ON_WINDOW = ["api", "isTauri", "AudioContext", "__TAURI_INTERNALS__"];
const restoreBrowser = [
  remember(Element.prototype),
  remember(HTMLElement.prototype),
  remember(Range.prototype),
  remember(URL),
  remember(document, ["elementFromPoint"]),
  remember(window, FAKED_ON_WINDOW),
];
afterAll(() => {
  vi.useRealTimers();
  for (const restore of restoreBrowser) restore();
  document.body.replaceChildren();
  for (const name of document.documentElement.getAttributeNames()) {
    document.documentElement.removeAttribute(name);
  }
});

/** Returns a function that puts the properties of `target` back as they are now. */
function remember(target: object, only?: readonly string[]): () => void {
  const names = () => only ?? Reflect.ownKeys(target);
  const before = new Map(
    names().map((name) => [name, Object.getOwnPropertyDescriptor(target, name)]),
  );
  return () => {
    for (const name of names()) {
      const original = before.get(name);
      if (original === undefined) Reflect.deleteProperty(target, name);
      else if (original.configurable) Object.defineProperty(target, name, original);
    }
  };
}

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
