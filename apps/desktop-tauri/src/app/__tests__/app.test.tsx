import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { SettingsProvider } from "../settings-context";
import { I18nRoot } from "../i18n-root";
import { App } from "../app";

const lifecycle = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));
vi.mock("@/features/account/account-gate", () => ({
  AccountGate: () => {
    useEffect(() => {
      lifecycle.mounts += 1;
      return () => {
        lifecycle.unmounts += 1;
      };
    }, []);
    return <p>issues area</p>;
  },
}));
vi.mock("@/features/todos/todos-page", () => ({ TodosPage: () => <p>todos area</p> }));
vi.mock("@/features/settings/settings-page", () => ({ SettingsPage: () => <p>settings area</p> }));

beforeEach(() => {
  installFakeApi();
  lifecycle.mounts = 0;
  lifecycle.unmounts = 0;
});

describe("app shell", () => {
  it("keeps the issues area mounted while another tab is open, so sync keeps running", async () => {
    const user = userEvent.setup();
    render(
      <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
        <I18nRoot>
          <App />
        </I18nRoot>
      </SettingsProvider>,
    );
    expect(screen.getByText("issues area")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByText("settings area")).toBeVisible();
    expect(screen.getByText("issues area")).not.toBeVisible();

    await user.click(screen.getByRole("button", { name: "Issues" }));
    expect(screen.getByText("issues area")).toBeVisible();
    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
  });
});
