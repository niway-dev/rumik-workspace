import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewFolderDialog } from "./new-folder-dialog";

afterEach(() => vi.restoreAllMocks());

describe("NewFolderDialog", () => {
  it("draws its name field with the shared web-ui input, not a bare browser field", () => {
    render(<NewFolderDialog open onOpenChange={vi.fn()} onCreate={vi.fn()} />);
    // The shared input carries the theme's colours; a bare <input> stayed white in the dark theme.
    expect(screen.getByLabelText("Folder name")).toHaveAttribute("data-slot", "input");
  });

  it("creates the trimmed name on Enter and closes first", () => {
    const onOpenChange = vi.fn();
    const onCreate = vi.fn();
    render(<NewFolderDialog open onOpenChange={onOpenChange} onCreate={onCreate} />);
    const field = screen.getByLabelText("Folder name");
    fireEvent.change(field, { target: { value: "  Specs  " } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onCreate).toHaveBeenCalledWith("Specs");
  });

  it("does nothing for an empty name", () => {
    const onCreate = vi.fn();
    render(<NewFolderDialog open onOpenChange={vi.fn()} onCreate={onCreate} />);
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "   " } });
    fireEvent.keyDown(screen.getByLabelText("Folder name"), { key: "Enter" });
    expect(onCreate).not.toHaveBeenCalled();
  });
});
