import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";

// `findBy*` and `waitFor` give up after 1 s by default, which a starved CI runner can exceed
// while rendering a screen. They resolve as soon as the element appears, so this costs a passing
// test nothing.
configure({ asyncUtilTimeout: 5_000 });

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
