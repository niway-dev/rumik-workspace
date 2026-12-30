import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "@rumik/web-ui";
import type { UpdateStatus } from "@/bindings";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import type { UpdateSource } from "./update-source";
import { useUpdateNotice } from "./use-update-notice";

const NONE: UpdateStatus = {
  currentVersion: "0.1.0",
  check: "idle",
  announce: false,
  readyVersion: null,
  installFailed: false,
};
const READY: UpdateStatus = { ...NONE, readyVersion: "0.2.0" };

function fakeSource(initial: UpdateStatus | null) {
  let handler: ((status: UpdateStatus) => void) | null = null;
  const stop = vi.fn();
  const restart = vi.fn(async () => null);
  const source: UpdateSource = {
    status: async () => initial,
    listen: async (next) => {
      handler = next;
      return stop;
    },
    check: async () => null,
    restart,
  };
  return {
    source,
    restart,
    stop,
    listening: () => handler !== null,
    emit: (status: UpdateStatus) => act(() => handler?.(status)),
  };
}

function Probe({ source }: { source: UpdateSource }) {
  useUpdateNotice(source);
  return <Toaster />;
}

describe("useUpdateNotice", () => {
  beforeEach(() => void installFakeApi());

  it("shows an update that was ready before the window listened, and restarts on request", async () => {
    const fake = fakeSource(READY);
    renderWithProviders(<Probe source={fake.source} />);

    expect(await screen.findByText("Rumik 0.2.0 is ready.")).toBeInTheDocument();
    expect(fake.restart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
    expect(fake.restart).toHaveBeenCalledOnce();
  });

  it("says nothing without an update, then shows the one an event brings", async () => {
    const fake = fakeSource(NONE);
    const { unmount } = renderWithProviders(<Probe source={fake.source} />);
    await waitFor(() => expect(fake.listening()).toBe(true));
    expect(screen.queryByText(/is ready/)).not.toBeInTheDocument();

    fake.emit(READY);
    expect(await screen.findByText("Rumik 0.2.0 is ready.")).toBeInTheDocument();

    unmount();
    await waitFor(() => expect(fake.stop).toHaveBeenCalledOnce());
  });

  it("replaces the notice when the install fails, and offers another try", async () => {
    const fake = fakeSource(READY);
    renderWithProviders(<Probe source={fake.source} />);
    await screen.findByText("Rumik 0.2.0 is ready.");

    fake.emit({ ...READY, installFailed: true });
    expect(await screen.findByText(/The update was not installed/)).toBeInTheDocument();
    expect(screen.queryByText("Rumik 0.2.0 is ready.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restart to update" })).toBeInTheDocument();
  });

  it("does not bring back a closed notice until there is something new to say", async () => {
    const fake = fakeSource(READY);
    renderWithProviders(<Probe source={fake.source} />);
    await screen.findByText("Rumik 0.2.0 is ready.");
    fireEvent.click(screen.getByRole("button", { name: "Close toast" }));
    await waitFor(() => expect(screen.queryByText(/is ready/)).not.toBeInTheDocument());

    // A check on the timer finds the same version.
    fake.emit({ ...READY, check: "checking" });
    fake.emit(READY);
    expect(screen.queryByText(/is ready/)).not.toBeInTheDocument();

    fake.emit({ ...READY, announce: true });
    expect(await screen.findByText("Rumik 0.2.0 is ready.")).toBeInTheDocument();
    fake.emit({ ...READY, readyVersion: "0.3.0" });
    expect(await screen.findByText("Rumik 0.3.0 is ready.")).toBeInTheDocument();
  });

  it("answers a check from the menu, and stays quiet about the others", async () => {
    const fake = fakeSource(NONE);
    renderWithProviders(<Probe source={fake.source} />);
    await waitFor(() => expect(fake.listening()).toBe(true));

    fake.emit({ ...NONE, check: "checking" });
    fake.emit({ ...NONE, check: "upToDate" });
    expect(screen.queryByText(/updates|up to date/)).not.toBeInTheDocument();

    fake.emit({ ...NONE, check: "checking", announce: true });
    expect(await screen.findByText("Checking for updates…")).toBeInTheDocument();
    fake.emit({ ...NONE, check: "upToDate", announce: true });
    expect(await screen.findByText("Rumik 0.1.0 is up to date.")).toBeInTheDocument();
    expect(screen.queryByText("Checking for updates…")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restart to update" })).not.toBeInTheDocument();

    fake.emit({ ...NONE, check: "failed", announce: true });
    expect(await screen.findByText(/could not be updated/)).toBeInTheDocument();
  });
});
