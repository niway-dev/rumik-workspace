import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "./popover";

const setup = () =>
  render(
    <Popover>
      <PopoverTrigger>Open</PopoverTrigger>
      <PopoverContent>
        <PopoverTitle>Share</PopoverTitle>
        <PopoverDescription>Anyone with the link</PopoverDescription>
        <button type="button">Copy link</button>
      </PopoverContent>
    </Popover>,
  );

describe("Popover", () => {
  it("keeps its content out of the page until the trigger is pressed", () => {
    setup();
    expect(screen.queryByText("Copy link")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByText("Copy link")).toBeInTheDocument();
  });

  it("labels the popup by its title and description", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    const popup = screen.getByRole("dialog");
    expect(popup).toHaveAccessibleName("Share");
    expect(popup).toHaveAccessibleDescription("Anyone with the link");
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    const user = userEvent.setup();
    setup();
    const trigger = screen.getByRole("button", { name: "Open" });
    await user.click(trigger);
    await user.keyboard("{Escape}");
    await screen.findByRole("button", { name: "Open" });
    expect(screen.queryByText("Copy link")).toBeNull();
    expect(trigger).toHaveFocus();
  });
});
