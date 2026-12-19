import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  CoachMark,
  GettingStartedCard,
  GettingStartedChip,
  type GettingStartedRow,
} from "../rumik/getting-started";

const ROWS: GettingStartedRow[] = [
  { id: "workspace", label: "Create your workspace", cta: "Open", done: true, skipped: false },
  {
    id: "agent",
    label: "Connect an agent",
    note: "Mint a scoped key.",
    where: "Settings → Agents",
    cta: "Set up",
    done: false,
    skipped: true,
  },
  { id: "keys", label: "Learn four keys", cta: "Practice", done: false, skipped: false },
];

const COPY = {
  title: "Getting started",
  headline: "2 left.",
  skippedBadge: "Skipped in setup",
  hide: "Hide Getting started",
  markLabel: "1 of 3 done",
};

describe("GettingStartedCard", () => {
  it("marks done, skipped and open rows and opens a row by its id", () => {
    const onOpen = vi.fn();
    const onHide = vi.fn();
    render(
      <GettingStartedCard
        copy={COPY}
        rows={ROWS}
        stones={ROWS}
        doneCount={1}
        total={3}
        onOpen={onOpen}
        onHide={onHide}
      />,
    );
    const card = screen.getByRole("region", { name: "Getting started" });
    expect(within(card).getByRole("img", { name: "1 of 3 done" })).toBeTruthy();

    const done = screen.getByRole("button", { name: /Create your workspace/ });
    expect(done.getAttribute("data-state")).toBe("done");
    expect(done.textContent).not.toContain("Open");

    const skipped = screen.getByRole("button", { name: /Connect an agent/ });
    expect(skipped.getAttribute("data-state")).toBe("skipped");
    expect(skipped.textContent).toContain("Skipped in setup");
    expect(skipped.textContent).toContain("Settings → Agents");

    fireEvent.click(screen.getByRole("button", { name: /Learn four keys/ }));
    expect(onOpen).toHaveBeenCalledWith("keys");
    fireEvent.click(screen.getByRole("button", { name: "Hide Getting started" }));
    expect(onHide).toHaveBeenCalledOnce();
  });
});

describe("GettingStartedChip", () => {
  it("shows the count and brings the card back", () => {
    const onShow = vi.fn();
    render(
      <GettingStartedChip
        title="Getting started"
        action="Show on Home"
        stones={ROWS}
        doneCount={1}
        total={7}
        onShow={onShow}
      />,
    );
    const chip = screen.getByRole("button", { name: /Getting started/ });
    expect(chip.textContent).toContain("1/7");
    fireEvent.click(chip);
    expect(onShow).toHaveBeenCalledOnce();
  });
});

describe("CoachMark", () => {
  it("is a named, non-modal dialog with its two actions", () => {
    const onPrimary = vi.fn();
    const onSecondary = vi.fn();
    render(
      <CoachMark
        step="Tip 1 of 2"
        title="Press C anywhere."
        body="Your first issue."
        primary="Next"
        onPrimary={onPrimary}
        secondary="Skip tips"
        onSecondary={onSecondary}
        placement="top-end"
      />,
    );
    const tip = screen.getByRole("dialog", { name: "Tip 1 of 2" });
    expect(tip.getAttribute("aria-modal")).toBe("false");
    fireEvent.click(within(tip).getByRole("button", { name: "Next" }));
    fireEvent.click(within(tip).getByRole("button", { name: "Skip tips" }));
    expect(onPrimary).toHaveBeenCalledOnce();
    expect(onSecondary).toHaveBeenCalledOnce();
  });
});
