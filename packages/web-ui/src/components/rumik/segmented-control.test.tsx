import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { SegmentedControl, type SegmentedControlProps } from "./segmented-control";
import { SettingsPage, SettingsRow } from "./settings/settings-page";

const options = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

function Theme({ onChange, disabled }: Partial<SegmentedControlProps>) {
  const [value, setValue] = useState("light");
  return (
    <SegmentedControl
      label="Theme"
      value={value}
      options={options}
      disabled={disabled}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

const radio = (name: string) => screen.getByRole("radio", { name });

describe("SegmentedControl", () => {
  it("is a named radio group with one option checked and one tab stop", () => {
    render(<Theme />);
    expect(screen.getByRole("radiogroup", { name: "Theme" })).toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(radio("Light")).toBeChecked();
    expect(screen.getAllByRole("radio").map((option) => option.tabIndex)).toEqual([-1, 0, -1]);
  });

  it("chooses with a click", () => {
    const onChange = vi.fn();
    render(<Theme onChange={onChange} />);
    fireEvent.click(radio("Dark"));
    expect(onChange).toHaveBeenCalledWith("dark");
    expect(radio("Dark")).toBeChecked();
  });

  it("moves and chooses with the arrows, wrapping around", async () => {
    const onChange = vi.fn();
    render(<Theme onChange={onChange} />);
    radio("Light").focus();
    fireEvent.keyDown(radio("Light"), { key: "ArrowRight" });
    await waitFor(() => expect(radio("Dark")).toHaveFocus());
    expect(radio("Dark")).toBeChecked();
    fireEvent.keyDown(radio("Dark"), { key: "ArrowRight" });
    await waitFor(() => expect(radio("System")).toHaveFocus());
    expect(radio("System")).toBeChecked();
    fireEvent.keyDown(radio("System"), { key: "ArrowLeft" });
    await waitFor(() => expect(radio("Dark")).toHaveFocus());
    expect(onChange.mock.calls.map(([value]) => value)).toEqual(["dark", "system", "dark"]);
  });

  it("does not change while disabled", () => {
    const onChange = vi.fn();
    render(<Theme onChange={onChange} disabled />);
    fireEvent.click(radio("Dark"));
    expect(onChange).not.toHaveBeenCalled();
    expect(radio("Light")).toBeChecked();
  });

  it("takes focus on the checked option when its settings row is the target", () => {
    render(
      <SettingsPage title="Preferences" target="theme">
        <SettingsRow settingId="theme" label="Theme">
          <Theme />
        </SettingsRow>
      </SettingsPage>,
    );
    expect(radio("Light")).toHaveFocus();
  });
});
