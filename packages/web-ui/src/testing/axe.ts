import axe from "axe-core";
import { expect } from "vitest";

/**
 * Rules jsdom cannot judge or that only make sense for a whole page. Contrast is checked on the
 * token values (`packages/tokens/src/contrast.test.ts`) and in a browser (`tools/parity-harness`,
 * `bun run a11y`).
 */
const DISABLED = ["color-contrast", "region"];

/** Accepted cases, as `[rule, selector]`. */
const ACCEPTED: [rule: string, selector: string][] = [
  // Base UI's focus guards carry a role only for WebKit; jsdom reports itself as WebKit.
  ["aria-command-name", "[data-base-ui-focus-guard]"],
  // A desktop tab has its close button beside it, out of the tab order; Delete closes from the tab.
  ["aria-required-children", '[role="tablist"][aria-orientation="horizontal"]'],
  // A mention's stored text is hidden and the member's name is drawn just before the link.
  ["link-name", 'a[href^="https://mention.rumik.invalid/"]'],
];

/** Fails with one line per axe violation: the rule, what it means and the element. */
export async function expectNoAxeViolations(root: Element, name = "screen"): Promise<void> {
  const { violations } = await axe.run(root, {
    resultTypes: ["violations"],
    rules: Object.fromEntries(DISABLED.map((id) => [id, { enabled: false }])),
  });
  const lines = violations.flatMap((violation) =>
    violation.nodes
      .filter(
        (node) =>
          !ACCEPTED.some(
            ([rule, selector]) =>
              rule === violation.id &&
              root.ownerDocument.querySelector(String(node.target[0]))?.matches(selector),
          ),
      )
      .map((node) => `${violation.id}: ${violation.help}\n    ${node.html}`),
  );
  expect(lines, `${name}: axe violations`).toEqual([]);
}
