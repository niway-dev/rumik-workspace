import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it } from "vitest";
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from "./alert-dialog";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./dialog";
import { Sheet, SheetContent, SheetTitle } from "./sheet";

describe("a caller's ref on a dialog", () => {
  it("reaches the popup of a dialog", async () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <Dialog open>
        <DialogContent ref={ref}>
          <DialogTitle>Title</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(ref.current).toBe(await screen.findByRole("dialog"));
  });

  it("reaches the popup of a confirmation", async () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <AlertDialog open>
        <AlertDialogContent ref={ref}>
          <AlertDialogTitle>Title</AlertDialogTitle>
        </AlertDialogContent>
      </AlertDialog>,
    );
    expect(ref.current).toBe(await screen.findByRole("alertdialog"));
  });

  it("reaches the popup of a sheet", async () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <Sheet open>
        <SheetContent ref={ref}>
          <SheetTitle>Title</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    expect(ref.current).toBe(await screen.findByRole("dialog"));
  });

  it("does not take away the return of focus to the opener", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent ref={createRef<HTMLDivElement>()}>
          <DialogTitle>Title</DialogTitle>
          <input autoFocus aria-label="Name" />
        </DialogContent>
      </Dialog>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "Open" })).toHaveFocus());
  });
});
