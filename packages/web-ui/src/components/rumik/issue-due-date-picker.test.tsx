import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IssueDueDatePicker, type IssueDueDatePickerProps } from "./issue-due-date-picker";

let rowId = 0;

function setup(overrides: Partial<IssueDueDatePickerProps> = {}) {
  const id = `i${++rowId}`;
  const onChange = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <>
      <div data-issue-row={id}>
        <button type="button" data-issue-title>
          Issue title
        </button>
      </div>
      <IssueDueDatePicker
        issueId={id}
        dueDate="2026-12-20"
        startDate={null}
        today="2026-12-16"
        weekStartsOn={7}
        locale="en-US"
        onChange={onChange}
        onClose={onClose}
        {...overrides}
      />
    </>,
  );
  return {
    id,
    onChange,
    onClose,
    view,
    row: () => document.querySelector(`[data-issue-row="${id}"]`)!,
  };
}

describe("IssueDueDatePicker", () => {
  it("moves the start date when the picked due date lands before it", () => {
    const { onChange, onClose } = setup({ startDate: "2026-12-18" });
    expect(screen.getByRole("grid")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /December 10th, 2026/ }));

    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      dueDate: "2026-12-10",
      startDate: "2026-12-08",
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("writes nothing when the picked day is already the due date", () => {
    const { onChange, onClose } = setup();
    fireEvent.click(screen.getByRole("button", { name: /December 20th, 2026/ }));
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("returns focus to the issue row when it closes", () => {
    const { onClose } = setup();
    fireEvent.click(screen.getByRole("button", { name: /December 22nd, 2026/ }));
    expect(onClose).toHaveBeenCalled();
    expect(document.querySelector("[data-issue-title]")).toHaveFocus();
  });

  it("closes for good when the issue disappears while open", async () => {
    const { onClose } = setup();
    expect(screen.getByRole("grid")).toBeVisible();

    act(() => {
      screen.getByRole("button", { name: "Issue title" }).remove();
    });

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
