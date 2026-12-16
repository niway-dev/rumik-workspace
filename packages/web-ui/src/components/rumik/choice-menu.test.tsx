import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChoiceMenu } from "./choice-menu";

const OPTIONS = [
  { value: "draft", label: "Draft" },
  { value: "published", label: "Published" },
] as const;

describe("ChoiceMenu", () => {
  it("shows the current choice and reports the picked one", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ChoiceMenu label="Status" value="draft" options={OPTIONS} onChange={onChange} />);
    const trigger = screen.getByRole("button", { name: "Status: Draft" });
    expect(document.querySelector("select")).toBeNull();
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitemradio", { name: "Published" }));
    expect(onChange).toHaveBeenCalledWith("published");
  });

  it("picks with the keyboard", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ChoiceMenu label="Status" value="draft" options={OPTIONS} onChange={onChange} />);
    screen.getByRole("button", { name: "Status: Draft" }).focus();
    await user.keyboard("{Enter}");
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("does not open when disabled", async () => {
    const user = userEvent.setup();
    render(
      <ChoiceMenu label="Status" value="draft" options={OPTIONS} onChange={vi.fn()} disabled />,
    );
    await user.click(screen.getByRole("button", { name: "Status: Draft" }));
    expect(screen.queryByRole("menuitemradio")).not.toBeInTheDocument();
  });
});
