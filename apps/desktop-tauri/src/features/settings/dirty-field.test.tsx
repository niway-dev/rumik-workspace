import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { DirtyField } from "./dirty-field";

/** A card's use of the field: the stored value changes before the save resolves. */
function setup(initial = "") {
  let finish: (accepted: boolean) => void = () => {};
  let change: (value: string) => void = () => {};
  const onSave = vi.fn();
  function Card() {
    const [stored, setStored] = useState(initial);
    change = setStored;
    return (
      <DirtyField
        id="path"
        stored={stored}
        saveLabel="Save"
        onSave={(value) => {
          onSave(value);
          return new Promise<boolean>((resolve) => {
            finish = (accepted) => {
              if (accepted) setStored(value);
              resolve(accepted);
            };
          });
        }}
      />
    );
  }
  render(<Card />);
  return {
    onSave,
    field: screen.getByRole("textbox"),
    finish: (accepted: boolean) => act(async () => finish(accepted)),
    change: (value: string) => act(() => change(value)),
  };
}

describe("DirtyField", () => {
  it("runs one save at a time", async () => {
    const user = userEvent.setup();
    const { field, onSave, finish } = setup();

    await user.type(field, "/a{Enter}{Enter}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledTimes(1);

    await finish(true);
    expect(field).toHaveValue("/a");
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  it("keeps what is typed while the save is on its way", async () => {
    const user = userEvent.setup();
    const { field, onSave, finish } = setup();

    await user.type(field, "/a{Enter}");
    await user.type(field, "bc");
    await finish(true);
    expect(field).toHaveValue("/abc");

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenLastCalledWith("/abc");
  });

  it("lets a change from outside replace what was typed once no save is running", async () => {
    const user = userEvent.setup();
    const { field, finish, change } = setup();

    await user.type(field, "/a{Enter}");
    await finish(true);
    await user.type(field, "bc");
    change("");
    expect(field).toHaveValue("");
  });

  it("keeps a refused value to be corrected", async () => {
    const user = userEvent.setup();
    const { field, finish, change } = setup("/old");

    await user.clear(field);
    await user.type(field, "/nope{Enter}");
    await finish(false);
    expect(field).toHaveValue("/nope");
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();

    change("");
    expect(field).toHaveValue("");
  });
});
