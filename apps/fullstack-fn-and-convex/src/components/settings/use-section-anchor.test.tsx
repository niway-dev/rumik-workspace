import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const location = { hash: "team-labels", pathname: "/w/acme/team/ENG/settings", state: {} };
vi.mock("@tanstack/react-router", () => ({
  useLocation: ({ select }: { select: (value: typeof location) => unknown }) => select(location),
}));

import { headingsOfSetting, useSectionAnchor } from "./use-section-anchor";

function Screen({ rows }: { rows: number }) {
  useSectionAnchor();
  return (
    <>
      {Array.from({ length: rows }, (_, index) => (
        <p key={index}>Loaded later</p>
      ))}
      <section>
        <h2>Labels</h2>
      </section>
    </>
  );
}

const scrollIntoView = vi.fn();
const settle = () => act(async () => {});

beforeEach(() => {
  scrollIntoView.mockClear();
  Element.prototype.scrollIntoView = scrollIntoView;
});
afterEach(() => {
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

describe("useSectionAnchor", () => {
  it("finds no heading for a hash that only names an inherited object member", () => {
    for (const hash of ["constructor", "__proto__", "toString"]) {
      expect(headingsOfSetting(hash)).toEqual([]);
    }
  });

  it("follows its section when content loads above it", async () => {
    const screen = render(<Screen rows={0} />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    screen.rerender(<Screen rows={3} />);
    await settle();
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("leaves the page alone once the member scrolls", async () => {
    const screen = render(<Screen rows={0} />);
    fireEvent.wheel(window);

    screen.rerender(<Screen rows={3} />);
    await settle();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });
});
