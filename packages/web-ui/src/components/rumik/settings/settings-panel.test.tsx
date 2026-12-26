import { fireEvent, render, screen } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { visibleSettings } from "../../../lib/settings/registry";
import { SettingsPanel, type SettingsPanelProps } from "./settings-panel";

const visible = visibleSettings({
  app: "desktop",
  signedIn: true,
  role: "owner",
  teams: [
    { id: "core", name: "Core", key: "COR", canManage: true, isMember: true },
    { id: "web", name: "Web", key: "WEB", canManage: true, isMember: true },
  ],
});

function mount(props: Partial<SettingsPanelProps> = {}) {
  const open = vi.fn();
  const view = render(
    <SettingsPanel
      visible={visible}
      current={{ page: "preferences" }}
      resolve={(target) => ({ onClick: () => open(target) })}
      {...props}
    />,
  );
  return { open, view, field: screen.getByRole("combobox", { name: "Search settings" }) };
}

const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const key = (element: Element, name: string) => fireEvent.keyDown(element, { key: name });
const selected = () =>
  screen.getAllByRole("option").findIndex((o) => o.getAttribute("aria-selected") === "true");

describe("SettingsPanel", () => {
  it("lists the pages by group, marks the current one and opens one", () => {
    const { open } = mount();
    expect(screen.getByRole("button", { name: "Preferences" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    for (const group of ["Account", "Features", "Workspace", "Teams"]) {
      expect(screen.getByText(group, { selector: "p" })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole("button", { name: "Members" }));
    expect(open).toHaveBeenCalledWith({ page: "members" });
  });

  it("says which pages open in the browser", () => {
    mount();
    expect(screen.getByRole("button", { name: /Integrations/ })).toContainElement(
      screen.getAllByRole("img", { name: "Opens in your browser" })[1]!,
    );
  });

  it("shows one disclosure per team, with the current team open", () => {
    const { open } = mount({ current: { page: "team-labels", teamId: "web" } });
    expect(screen.getByRole("button", { name: "Core" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Web" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Core" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Statuses" })[0]!);
    expect(open).toHaveBeenCalledWith({ page: "team-statuses", teamId: "core" });
  });

  it("draws the current team open on the first paint", () => {
    let open: (string | null)[] = [];
    // A layout effect sees what is painted first, before the passive effects run.
    function FirstPaint() {
      useLayoutEffect(() => {
        const buttons = document.querySelectorAll('button[aria-expanded="true"]');
        open = [...buttons].map((button) => button.textContent);
      }, []);
      return null;
    }
    render(
      <>
        <SettingsPanel
          visible={visible}
          current={{ page: "team-labels", teamId: "web" }}
          resolve={() => ({})}
        />
        <FirstPaint />
      </>,
    );
    expect(open).toEqual(["WWeb"]);
  });

  it("replaces the groups with results and moves through them from the field", () => {
    const { open, field } = mount();
    field.focus();
    type(field, "time zone");
    expect(screen.queryByRole("button", { name: "Members" })).not.toBeInTheDocument();
    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThan(1);
    expect(screen.getByRole("status")).toHaveTextContent(`${options.length} results`);
    expect(selected()).toBe(0);
    expect(field).toHaveAttribute("aria-activedescendant", options[0]!.id);

    key(field, "ArrowUp");
    expect(selected()).toBe(options.length - 1);
    key(field, "ArrowDown");
    key(field, "ArrowDown");
    expect(selected()).toBe(1);
    expect(field).toHaveFocus();

    key(field, "Enter");
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ page: "general", settingId: "workspace-time-zone" }),
    );
  });

  it("opens a result through the app's link", () => {
    const { field } = mount({
      resolve: (target) => ({ href: `#${target.settingId ?? target.page}` }),
    });
    type(field, "idioma");
    expect(screen.getByRole("option")).toHaveAttribute("href", "#language");
  });

  it("clears with Escape, then leaves the field", () => {
    const { field } = mount();
    field.focus();
    type(field, "time");
    const outside = vi.fn();
    document.addEventListener("keydown", outside);
    key(field, "Escape");
    expect(field).toHaveValue("");
    expect(field).toHaveFocus();
    expect(outside).not.toHaveBeenCalled();
    key(field, "Escape");
    expect(field).not.toHaveFocus();
    document.removeEventListener("keydown", outside);
  });

  it("says when nothing matches and offers the whole list again", () => {
    const { field } = mount();
    type(field, "kubernetes");
    expect(screen.getByRole("status")).toHaveTextContent("No settings match “kubernetes”");
    expect(field).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "Show all settings" }));
    expect(field).toHaveValue("");
    expect(field).toHaveFocus();
    expect(screen.getByRole("button", { name: "Members" })).toBeInTheDocument();
  });

  it("focuses the search on /, except while typing or while the app blocks it", () => {
    const blocked = { current: true };
    const { field } = mount({ isShortcutBlocked: () => blocked.current });
    key(document.body, "/");
    expect(field).not.toHaveFocus();
    blocked.current = false;
    const other = document.body.appendChild(document.createElement("input"));
    other.focus();
    key(other, "/");
    expect(field).not.toHaveFocus();
    other.remove();
    key(document.body, "/");
    expect(field).toHaveFocus();
  });
});
