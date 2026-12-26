import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterAll, vi } from "vitest";

const realSetTimeout = globalThis.setTimeout;

// `findBy*` and `waitFor` give up after 1 s by default, which a starved CI runner can exceed
// while rendering a screen. They resolve as soon as the element appears, so this costs a passing
// test nothing.
configure({ asyncUtilTimeout: 5_000 });

// `@tiptap/react` schedules `editor.destroy()` via `setTimeout(..., 1)` on unmount to survive
// StrictMode double-mounts. When a Vitest worker runs multiple files sequentially (such as under
// `--maxWorkers=40%`), jsdom tears down `window` immediately after the file's final `afterEach`,
// letting that 1 ms timer fire with `ReferenceError: window is not defined`. Draining real timers
// once per file in `afterAll` lets Tiptap finish destroying while `window` is still mounted.
afterAll(async () => {
  cleanup();
  if (!vi.isFakeTimers()) {
    await new Promise((resolve) => realSetTimeout(resolve, 10));
  }
});

// jsdom's Blob has no `arrayBuffer`, which the upload hashes the file with; every browser Rumik
// supports has it.
if (typeof Blob.prototype.arrayBuffer !== "function") {
  Blob.prototype.arrayBuffer = function (this: Blob) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
    });
  };
}
