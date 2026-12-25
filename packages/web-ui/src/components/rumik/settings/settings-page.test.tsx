import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SETTING_HIGHLIGHT_MS,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsTable,
  type SettingsPageProps,
} from "./settings-page";

afterEach(() => vi.useRealTimers());

function page(props: Partial<SettingsPageProps> = {}) {
  return (
    <SettingsPage title="General" crumb={["Core"]} teamName="Core" {...props}>
      <SettingsGroup title="Team" scope="team">
        <SettingsRow settingId="team-name" label="Name">
          <input aria-label="Team name" />
        </SettingsRow>
        <SettingsRow settingId="team-key" label="Key" hint="Short name.">
          COR
        </SettingsRow>
      </SettingsGroup>
    </SettingsPage>
  );
}

const row = (id: string) => document.querySelector(`[data-setting-id="${id}"]`)!;

describe("SettingsPage", () => {
  it("shows the title, the crumb and who the group applies to", () => {
    render(page());
    expect(screen.getByRole("heading", { level: 1, name: "General" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Team" })).toBeInTheDocument();
    expect(screen.getByText("Everyone in Core")).toBeInTheDocument();
  });

  it("scrolls to the target row, focuses its control and lights it for a moment", () => {
    vi.useFakeTimers();
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const { rerender } = render(page({ target: "team-name", targetKey: 1 }));
    expect(scroll).toHaveBeenCalledOnce();
    expect(screen.getByRole("textbox", { name: "Team name" })).toHaveFocus();
    expect(row("team-name")).toHaveAttribute("data-highlighted", "true");
    expect(row("team-key")).not.toHaveAttribute("data-highlighted");

    act(() => vi.advanceTimersByTime(SETTING_HIGHLIGHT_MS));
    expect(row("team-name")).not.toHaveAttribute("data-highlighted");

    rerender(page({ target: "team-name", targetKey: 2 }));
    expect(row("team-name")).toHaveAttribute("data-highlighted", "true");
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });

  it("focuses the row itself when it has no control", () => {
    render(page({ target: "team-key" }));
    expect(row("team-key")).toHaveFocus();
  });

  it("names a table and says when it is empty", () => {
    render(
      <SettingsPage title="Agents">
        <SettingsTable
          label="Agents"
          columns={[{ key: "name", header: "Name" }]}
          rows={[]}
          empty="No agents yet."
        />
      </SettingsPage>,
    );
    expect(screen.getByRole("table", { name: "Agents" })).toBeInTheDocument();
    expect(screen.getByText("No agents yet.")).toBeInTheDocument();
  });
});

describe("a group and a table on their own", () => {
  it("lights a group that is the setting and focuses the card, not the button inside it", () => {
    render(
      <SettingsPage title="Members" target="invitations">
        <SettingsGroup title="Pending invitations" settingId="invitations">
          <button type="button">Revoke</button>
        </SettingsGroup>
      </SettingsPage>,
    );
    expect(row("invitations")).toHaveAttribute("data-highlighted", "true");
    expect(row("invitations")).toHaveFocus();
  });

  it("names each cell after its column, and keeps a hidden header for a screen reader", () => {
    render(
      <SettingsTable
        label="Teams"
        columns={[
          { key: "name", header: "Team" },
          { key: "key", header: "Key" },
          { key: "actions", header: "Actions", hideHeader: true },
        ]}
        rows={[{ id: "a", cells: ["Core", "COR", null] }]}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Actions" })).toBeInTheDocument();
    expect([...document.querySelectorAll("td")].map((cell) => cell.dataset.label)).toEqual([
      undefined,
      "Key",
      undefined,
    ]);
  });
});
