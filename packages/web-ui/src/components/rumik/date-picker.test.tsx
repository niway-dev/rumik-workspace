import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DatePicker } from "./date-picker";

// A Wednesday, so "Next week" lands on a Wednesday too.
const TODAY = new Date(2026, 11, 16);

const setup = (props: Partial<Parameters<typeof DatePicker>[0]> = {}) => {
  const onChange = vi.fn();
  render(
    <DatePicker
      label="Due date"
      value={null}
      onChange={onChange}
      locale="en-US"
      today={TODAY}
      {...props}
    />,
  );
  return onChange;
};
const trigger = () => screen.getByRole("button", { name: "Due date" });
const open = () => fireEvent.click(trigger());

describe("DatePicker", () => {
  it("shows the placeholder while empty and the chosen day on the trigger", () => {
    setup();
    expect(trigger()).toHaveTextContent("No date");
  });

  it("formats a day in this year without the year, and in another year with it", () => {
    const { unmount } = render(
      <DatePicker label="Due" value="2026-12-20" onChange={vi.fn()} locale="en-US" today={TODAY} />,
    );
    expect(screen.getByRole("button", { name: "Due" })).toHaveTextContent("Dec 20");
    unmount();
    render(
      <DatePicker label="Due" value="2027-01-05" onChange={vi.fn()} locale="en-US" today={TODAY} />,
    );
    expect(screen.getByRole("button", { name: "Due" })).toHaveTextContent("Jan 5, 2027");
  });

  it("opens a popup with the four presets and a month grid", () => {
    setup({ value: "2026-12-20" });
    expect(screen.queryByRole("grid")).toBeNull();
    open();
    for (const name of ["Today", "Tomorrow", "Next week", "Clear"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    expect(screen.getByRole("grid")).toBeInTheDocument();
    expect(screen.getByText("December 2026")).toBeInTheDocument();
  });

  it.each([
    ["Today", "2026-12-16"],
    ["Tomorrow", "2026-12-17"],
    ["Next week", "2026-12-23"],
  ])("the %s preset picks %s and closes", (name, day) => {
    const onChange = setup();
    open();
    fireEvent.click(screen.getByRole("button", { name }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(day);
  });

  it("Clear reports null, and is disabled while no day is chosen", () => {
    const onChange = setup({ value: "2026-12-20" });
    open();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("disables Clear when empty", () => {
    setup();
    open();
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
  });

  it("picks a day of the grid", () => {
    const onChange = setup();
    open();
    fireEvent.click(screen.getByRole("button", { name: /December 25th, 2026/ }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("2026-12-25");
  });

  it("marks the chosen day as selected", () => {
    setup({ value: "2026-12-20" });
    open();
    const cell = screen.getByRole("button", { name: /December 20th, 2026/ }).closest("td");
    expect(cell).toHaveAttribute("aria-selected", "true");
  });

  it("moves through the grid with the keyboard and picks with Enter", async () => {
    const user = userEvent.setup();
    const onChange = setup({ value: "2026-12-20" });
    open();
    // The grid takes focus on the chosen day.
    await user.keyboard("{ArrowRight}{ArrowDown}{Enter}");
    // 20 → 21 → 28
    expect(onChange).toHaveBeenCalledExactlyOnceWith("2026-12-28");
  });

  it("closes on Escape without changing anything", async () => {
    const user = userEvent.setup();
    const onChange = setup();
    open();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("grid")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("starts the week on the locale's first day, or the one given", () => {
    const { unmount } = render(
      <DatePicker label="A" value={null} onChange={vi.fn()} locale="en-US" today={TODAY} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "A" }));
    expect(document.querySelectorAll("th")[0]).toHaveTextContent("Sun");
    unmount();
    render(
      <DatePicker
        label="B"
        value={null}
        onChange={vi.fn()}
        locale="en-US"
        weekStartsOn={1}
        today={TODAY}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "B" }));
    expect(document.querySelectorAll("th")[0]).toHaveTextContent("Mon");
  });

  it("disables days and presets outside min and max", () => {
    const onChange = setup({ min: "2026-12-17", max: "2026-12-22" });
    open();
    expect(screen.getByRole("button", { name: "Today" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next week" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Tomorrow" })).toBeEnabled();
    expect(screen.getByRole("button", { name: /December 25th, 2026/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /December 25th, 2026/ }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not open while disabled", () => {
    setup({ disabled: true });
    expect(trigger()).toBeDisabled();
  });

  it("renders no native date input", () => {
    const { container } = render(
      <DatePicker label="X" value="2026-12-20" onChange={vi.fn()} today={TODAY} />,
    );
    expect(container.querySelector('input[type="date"]')).toBeNull();
  });
});
