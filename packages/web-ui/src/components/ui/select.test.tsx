import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as stylex from "@stylexjs/stylex";
import { overlayMotion } from "./motion";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select";

// The popup mounts in its `starting` state, so it carries the kind's resting and "from" layers
// until Base UI moves it to `idle`; either way it carries the kind's transition rules.
const classesOf = (kind: Parameters<typeof overlayMotion>[0]) =>
  stylex.props(...overlayMotion(kind, "starting")).className!.split(" ");

const popupClasses = (alignItemWithTrigger?: boolean) => {
  const view = render(
    <Select defaultValue="a">
      <SelectTrigger aria-label="Pick">
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={alignItemWithTrigger}>
        <SelectItem value="a">Alpha</SelectItem>
        <SelectItem value="b">Beta</SelectItem>
      </SelectContent>
    </Select>,
  );
  fireEvent.click(screen.getByRole("combobox", { name: "Pick" }));
  const popup = document.querySelector('[data-slot="select-content"]')!;
  const classes = popup.className.split(" ");
  view.unmount();
  return classes;
};

describe("SelectContent motion", () => {
  it("fades in when it aligns over the trigger, which is the default", () => {
    const classes = popupClasses();
    for (const name of classesOf("menu-fade")) expect(classes).toContain(name);
    // No scale: Base UI measures an aligned popup and owns its transform origin.
    const scale = classesOf("menu").filter((name) => !classesOf("menu-fade").includes(name));
    expect(scale.length).toBeGreaterThan(0);
    for (const name of scale) expect(classes).not.toContain(name);
  });

  it("scales from the trigger when it does not align", () => {
    const classes = popupClasses(false);
    for (const name of classesOf("menu")) expect(classes).toContain(name);
  });
});
