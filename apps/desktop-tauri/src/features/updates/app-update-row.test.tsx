import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateStatus } from "@/bindings";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { AppUpdateRow } from "./app-update-row";
import type { UpdateSource } from "./update-source";

const IDLE: UpdateStatus = {
  currentVersion: "0.1.0",
  check: "idle",
  announce: false,
  readyVersion: null,
  installFailed: false,
};
const row = { settingId: "app-updates", label: "App updates", hint: "Checks by itself." };

async function renderRow(initial: UpdateStatus = IDLE) {
  let handler: ((status: UpdateStatus) => void) | null = null;
  const check = vi.fn(async () => null);
  const restart = vi.fn(async () => null);
  const source: UpdateSource = {
    status: async () => initial,
    listen: async (next) => {
      handler = next;
      return () => undefined;
    },
    check,
    restart,
  };
  renderWithProviders(<AppUpdateRow row={row} source={source} />);
  await screen.findByRole("status");
  return { check, restart, emit: (status: UpdateStatus) => act(() => handler?.(status)) };
}

const checkButton = () => screen.queryByRole("button", { name: "Check for updates" });

describe("AppUpdateRow", () => {
  beforeEach(() => void installFakeApi());

  it("shows the version, checks on request and says what it found", async () => {
    const { check, emit } = await renderRow();
    expect(screen.getByText(/Version 0\.1\.0\./)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Checks by itself.");

    fireEvent.click(checkButton()!);
    expect(check).toHaveBeenCalledOnce();

    emit({ ...IDLE, check: "checking" });
    expect(screen.getByRole("status")).toHaveTextContent("Checking for updates…");
    expect(checkButton()).toBeDisabled();
    emit({ ...IDLE, check: "downloading" });
    expect(screen.getByRole("status")).toHaveTextContent("Downloading the update…");

    emit({ ...IDLE, check: "upToDate" });
    expect(screen.getByRole("status")).toHaveTextContent("Rumik 0.1.0 is up to date.");
    expect(checkButton()).toBeEnabled();

    emit({ ...IDLE, check: "failed" });
    expect(screen.getByRole("status")).toHaveTextContent("Rumik could not be updated.");
    expect(checkButton()).toBeEnabled();
  });

  it("offers the restart once an update is ready", async () => {
    const { restart } = await renderRow({ ...IDLE, readyVersion: "0.2.0" });
    expect(screen.getByRole("status")).toHaveTextContent("Rumik 0.2.0 is ready.");
    expect(checkButton()).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
    expect(restart).toHaveBeenCalledOnce();
  });

  it("has no button in a copy that does not update itself", async () => {
    await renderRow({ ...IDLE, check: "unsupported" });
    expect(screen.getByRole("status")).toHaveTextContent("does not update itself");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
