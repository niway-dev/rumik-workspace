import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { UsernameSetting } from "./username-setting";

describe("UsernameSetting", () => {
  it("offers no field until the username is known", () => {
    render(<UsernameSetting ready={false} username={null} suggested="" onSave={vi.fn()} />);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("shows the suggestion to a member without one, and saves what they type as a handle", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => null);
    render(<UsernameSetting ready username={null} suggested="ana.ruiz" onSave={onSave} />);
    const field = screen.getByRole("textbox", { name: "Username" });
    expect(field).toHaveValue("");
    expect(field).toHaveAttribute("placeholder", "ana.ruiz");

    await user.type(field, "@Ana{Enter}");
    expect(onSave).toHaveBeenCalledWith("ana");
  });
});
