import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";
import { toast } from "sonner";
import { afterAll, afterEach } from "vitest";

// `findBy*` and `waitFor` give up after 1 s by default, which a starved CI runner can exceed
// while rendering a screen. They resolve as soon as the element appears, so this costs a passing
// test nothing.
configure({ asyncUtilTimeout: 5_000 });

// sonner keeps toasts in a module-wide store and replays the active ones into a newly mounted
// Toaster, so without this a toast from one test appears in the next.
afterEach(() => {
  toast.dismiss();
});

// Tiptap's React binding destroys an unmounted editor on a 1 ms timer. When a file's last test
// unmounts an editor, that timer could fire after Vitest tears jsdom down and throw
// "window is not defined" as an unhandled error. Waiting a moment after the file lets it run.
afterAll(() => new Promise((resolve) => setTimeout(resolve, 20)));

// jsdom does not implement matchMedia, which the theme effect subscribes to.
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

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
