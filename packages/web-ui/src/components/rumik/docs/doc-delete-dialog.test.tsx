import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DocDeleteDialog } from "./doc-delete-dialog";

describe("DocDeleteDialog", () => {
  it("says that restoring does not bring the sharing back, and waits for the answer", async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<DocDeleteDialog open title="Runbook" onConfirm={onConfirm} onClose={onClose} />);
    const dialog = screen.getByRole("alertdialog", { name: "Move “Runbook” to Trash?" });
    expect(dialog).toHaveTextContent("Restoring it does not bring the sharing back.");
    expect(onConfirm).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Move to Trash" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("closes on Cancel without deleting", async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<DocDeleteDialog open title="Runbook" onConfirm={onConfirm} onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("shows nothing while closed", () => {
    render(<DocDeleteDialog open={false} title="Runbook" onConfirm={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});
