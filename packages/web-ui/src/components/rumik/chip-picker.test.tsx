import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ChipPicker, type ChipOption } from "./chip-picker";

const PROJECTS: ChipOption[] = [
  { value: "p1", label: "Launch" },
  { value: "p2", label: "Billing" },
];

function Single(props: {
  options?: ChipOption[];
  onCreate?: (name: string) => Promise<string | void>;
  createDisabledReason?: string;
}) {
  const [value, setValue] = useState("");
  return (
    <ChipPicker
      label="Project"
      searchPlaceholder="Move to project…"
      options={props.options ?? PROJECTS}
      value={value}
      onChange={setValue}
      onCreate={props.onCreate}
      createLabel={(name) => `+ Create project "${name}"`}
      createDisabledReason={props.createDisabledReason}
    />
  );
}

function Multi(props: { onCreate?: (name: string) => Promise<string | void> }) {
  const [value, setValue] = useState<string[]>(["p2"]);
  return (
    <ChipPicker
      multiple
      label="Labels"
      emptyText="Labels"
      options={PROJECTS}
      value={value}
      onChange={setValue}
      onCreate={props.onCreate}
      createLabel={(name) => `+ Create label "${name}"`}
    />
  );
}

const chip = (name: string) => screen.getByRole("combobox", { name: new RegExp(`^${name}:`) });
const input = () => screen.getByRole("combobox", { name: /^Search / });

// The user is created after render, as the dialog tests do: one created before it does not open
// the popup in jsdom.
function renderWith(ui: ReactElement) {
  render(ui);
  return userEvent.setup();
}

async function openAndType(user: ReturnType<typeof userEvent.setup>, text: string) {
  fireEvent.click(chip("Project"));
  await user.type(input(), text);
}

describe("ChipPicker creatable rows", () => {
  it("focuses the search field when it opens", async () => {
    renderWith(<Single onCreate={vi.fn()} />);
    fireEvent.click(chip("Project"));
    await waitFor(() => expect(input()).toHaveFocus());
  });

  it("shows the create row only for a name no option has", async () => {
    const user = renderWith(<Single onCreate={vi.fn()} />);
    await openAndType(user, "Fresh");
    expect(await screen.findByRole("option", { name: '+ Create project "Fresh"' })).toBeVisible();
  });

  it("hides the create row for an exact match, ignoring case", async () => {
    const user = renderWith(<Single onCreate={vi.fn()} />);
    await openAndType(user, "launch");
    await screen.findByRole("option", { name: "Launch" });
    expect(screen.queryByRole("option", { name: /Create project/ })).not.toBeInTheDocument();
  });

  it("hides the create row for a blank search", async () => {
    const user = renderWith(<Single onCreate={vi.fn()} />);
    fireEvent.click(chip("Project"));
    await user.type(input(), "   ");
    expect(screen.queryByRole("option", { name: /Create project/ })).not.toBeInTheDocument();
  });

  it("has no create row without onCreate", async () => {
    const user = renderWith(<Single />);
    await openAndType(user, "Fresh");
    expect(screen.queryByRole("option", { name: /Create project/ })).not.toBeInTheDocument();
  });

  it("creates on Enter and selects the id onCreate resolves to", async () => {
    const onCreate = vi.fn(async () => "p9");
    const user = renderWith(<Single onCreate={onCreate} />);
    await openAndType(user, "Fresh");
    await screen.findByRole("option", { name: '+ Create project "Fresh"' });
    await user.keyboard("{Enter}");
    await waitFor(() => expect(chip("Project")).toHaveAccessibleName("Project: Fresh"));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate).toHaveBeenCalledWith("Fresh");
  });

  it("shows the disabled reason on the row and does not create", async () => {
    const onCreate = vi.fn(async () => "p9");
    const user = renderWith(
      <Single onCreate={onCreate} createDisabledReason="Needs a connection" />,
    );
    await openAndType(user, "Fresh");
    const row = await screen.findByRole("option", { name: /Create project "Fresh"/ });
    expect(row).toHaveTextContent("Needs a connection");
    expect(row).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Enter}");
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("keeps the typed text and shows the error when creating fails", async () => {
    const onCreate = vi.fn(async () => {
      throw new Error("No permission to write this project");
    });
    const user = renderWith(<Single onCreate={onCreate} />);
    await openAndType(user, "Fresh");
    await screen.findByRole("option", { name: '+ Create project "Fresh"' });
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("No permission");
    expect(input()).toHaveValue("Fresh");
  });
});

describe("ChipPicker multiple", () => {
  it("lists the picked options first, as checkboxes", async () => {
    renderWith(<Multi />);
    fireEvent.click(screen.getByRole("combobox", { name: /^Labels:/ }));
    const names = (await screen.findAllByRole("option")).map((row) => row.textContent);
    expect(names[0]).toContain("Billing");
    expect(names[1]).toContain("Launch");
  });

  it("marks a picked row with its checkbox only, not the vendored check icon", async () => {
    renderWith(<Multi />);
    fireEvent.click(screen.getByRole("combobox", { name: /^Labels:/ }));
    const picked = await screen.findByRole("option", { name: /Billing/ });
    expect(picked).toHaveTextContent("✓");
    expect(picked.querySelectorAll("svg")).toHaveLength(0);
  });

  it("keeps the check icon on the selected row of a single picker", async () => {
    render(
      <ChipPicker
        label="Project"
        options={PROJECTS}
        value="p1"
        onChange={() => {}}
        searchPlaceholder="Move to project…"
      />,
    );
    fireEvent.click(chip("Project"));
    const selected = await screen.findByRole("option", { name: /Launch/ });
    expect(selected.querySelectorAll("svg")).toHaveLength(1);
  });

  it("appends the created id to the picked ids", async () => {
    const onCreate = vi.fn(async () => "l9");
    const user = renderWith(<Multi onCreate={onCreate} />);
    fireEvent.click(screen.getByRole("combobox", { name: /^Labels:/ }));
    await user.type(input(), "Urgent");
    await screen.findByRole("option", { name: '+ Create label "Urgent"' });
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: /^Labels:/ })).toHaveAccessibleName(
        "Labels: Billing, Urgent",
      ),
    );
    expect(onCreate).toHaveBeenCalledWith("Urgent");
  });
});
