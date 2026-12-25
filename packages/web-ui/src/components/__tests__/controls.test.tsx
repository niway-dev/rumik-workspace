import { layers } from "@rumik/tokens/layers.stylex";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as stylex from "@stylexjs/stylex";
import { describe, expect, it, vi } from "vitest";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { popupStyles } from "../ui/popup";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";

describe("Switch", () => {
  it("is a named switch that Space toggles and Enter does not", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<Switch aria-label="Sync on start" onCheckedChange={onCheckedChange} />);
    const control = screen.getByRole("switch", { name: "Sync on start" });
    expect(control).not.toBeChecked();

    await user.tab();
    expect(control).toHaveFocus();
    await user.keyboard(" ");
    expect(control).toBeChecked();
    await user.keyboard("{Enter}");
    expect(control).toBeChecked();
    expect(onCheckedChange).toHaveBeenCalledTimes(1);
  });

  it("does not toggle while disabled", async () => {
    const onCheckedChange = vi.fn();
    render(<Switch aria-label="Sync" disabled onCheckedChange={onCheckedChange} />);
    await userEvent.setup().click(screen.getByRole("switch", { name: "Sync" }));
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});

describe("Enter on a checkbox or switch in a form", () => {
  it.each([
    ["checkbox", Checkbox],
    ["switch", Switch],
  ] as const)("submits without toggling the %s", async (role, Control) => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Control aria-label="Public" />
        <button type="submit">Save</button>
      </form>,
    );
    const control = screen.getByRole(role, { name: "Public" });

    await user.tab();
    await user.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(control).not.toBeChecked();
  });
});

describe("Button", () => {
  it("draws publish apart from the primary button", () => {
    render(
      <>
        <Button>Save</Button>
        <Button variant="publish">Publish 3</Button>
      </>,
    );
    expect(screen.getByRole("button", { name: "Publish 3" }).className).not.toBe(
      screen.getByRole("button", { name: "Save" }).className,
    );
  });
});

describe("a popup opened inside a dialog", () => {
  const classesOf = (style: stylex.StyleXStyles) =>
    (stylex.props(style).className ?? "").split(" ");

  const teamSelect = (
    <Select defaultValue="Dev" open>
      <SelectTrigger aria-label="Team">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="Dev">Dev</SelectItem>
      </SelectContent>
    </Select>
  );
  // The positioner is the element that carries the z-index; the popup is its child.
  const positioner = () =>
    document.querySelector('[data-slot="select-content"]')!.parentElement as HTMLElement;

  it("takes the popover layer on a page", () => {
    render(teamSelect);
    for (const name of classesOf(popupStyles.layerPopover)) {
      expect(positioner().classList).toContain(name);
    }
  });

  it("takes the dialog layer inside one, so it draws above it", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Move issue</DialogTitle>
          {teamSelect}
        </DialogContent>
      </Dialog>,
    );
    for (const name of classesOf(popupStyles.layerDialog)) {
      expect(positioner().classList).toContain(name);
    }
    expect(classesOf(popupStyles.layerDialog)).not.toEqual(classesOf(popupStyles.layerPopover));
  });

  it("stays under a tooltip", () => {
    expect(layers.tooltip).toBeGreaterThan(layers.dialog);
  });
});
