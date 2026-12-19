import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import en from "../../../../../packages/i18n/messages/en.json";
import es from "../../../../../packages/i18n/messages/es.json";
import type {
  DictationSettings,
  DictationSettingsPatch,
  InstallStatus,
  SttStatus,
} from "@/bindings";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { DictationSettingsCard, type DictationSettingsApi } from "./dictation-settings-card";

const MODEL = {
  id: "m1",
  displayName: "Whisper small",
  license: "MIT",
  languages: ["en"],
  bytes: 670_000_000,
  installed: false,
  supported: true,
};

function status(over: Partial<SttStatus> = {}, model: Partial<typeof MODEL> = {}): SttStatus {
  return {
    supported: true,
    runtimeInstalled: false,
    models: [{ ...MODEL, ...model }],
    engine: { state: "notInstalled" },
    install: null,
    catalogProblems: [],
    ...over,
  };
}

const running: InstallStatus = {
  phase: "model",
  file: "model.onnx",
  doneBytes: 335_000_000,
  totalBytes: 670_000_000,
  error: null,
  cancelled: false,
};

function fake(initial: Partial<DictationSettings> = {}, sttStatus: SttStatus = status()) {
  let stored: DictationSettings = {
    enabled: false,
    modelId: "m1",
    saveAudio: false,
    retention: "30d",
    ...initial,
  };
  let current = sttStatus;
  const api = {
    getSettings: vi.fn(async () => stored),
    setSettings: vi.fn(async (patch: DictationSettingsPatch) => {
      stored = {
        enabled: patch.enabled ?? stored.enabled,
        modelId: patch.modelId ?? stored.modelId,
        saveAudio: patch.saveAudio ?? stored.saveAudio,
        retention: patch.retention ?? stored.retention,
      };
      return stored;
    }),
    status: vi.fn(async () => current),
    install: vi.fn(async (_modelId: string): Promise<unknown> => null),
    cancelInstall: vi.fn(async (): Promise<unknown> => null),
  } satisfies DictationSettingsApi;
  return {
    api,
    setStatus(next: SttStatus) {
      current = next;
    },
  };
}

const POLL = 5;

describe("DictationSettingsCard", () => {
  it("is off by default and reads state only: nothing is written, installed or started", async () => {
    installFakeApi();
    const f = fake();
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    const dictation = await screen.findByRole("switch", { name: "Dictation" });
    expect(dictation).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Save audio on this device" })).not.toBeChecked();
    expect(f.api.setSettings).not.toHaveBeenCalled();
    expect(f.api.install).not.toHaveBeenCalled();
  });

  it("shows the download size before anything is downloaded, and turning on downloads nothing", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const f = fake();
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    expect(
      await screen.findByText("Whisper small: about 670 MB, downloaded once, runs on this device."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Dictation" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Dictation" })).toBeChecked());
    expect(f.api.setSettings).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, saveAudio: null }),
    );
    expect(screen.getByText("Install the speech model before you use dictation.")).toBeVisible();
    expect(f.api.install).not.toHaveBeenCalled();
  });

  it("explains an unsupported OS and keeps the switch disabled", async () => {
    installFakeApi();
    const f = fake({}, status({ supported: false }));
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    expect(
      await screen.findByText("Local dictation is not available on this operating system yet."),
    ).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Dictation" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Install" })).not.toBeInTheDocument();
  });

  it("installs on request, shows live progress, and stops polling when idle", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const f = fake();
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    await user.click(await screen.findByRole("button", { name: "Install" }));
    expect(f.api.install).toHaveBeenCalledExactlyOnceWith("m1");

    f.setStatus(status({ install: running }));
    expect(
      await screen.findByText("Downloading the speech model: 335 MB of 670 MB"),
    ).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Install progress" })).toHaveValue(335_000_000);

    f.setStatus(status({ runtimeInstalled: true }, { installed: true }));
    expect(await screen.findByText("Installed. It runs on this device.")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    const calls = f.api.status.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, POLL * 6));
    expect(f.api.status.mock.calls.length).toBe(calls);
  });

  it("does not poll while no install runs", async () => {
    installFakeApi();
    const f = fake();
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    await screen.findByRole("button", { name: "Install" });
    await new Promise((resolve) => setTimeout(resolve, POLL * 6));
    expect(f.api.status).toHaveBeenCalledTimes(1);
  });

  it("cancels a running install", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const f = fake({}, status({ install: running }));
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(f.api.cancelInstall).toHaveBeenCalledTimes(1);
  });

  it("shows a failed install and resumes it", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const failed: InstallStatus = { ...running, error: "connection reset" };
    const f = fake({}, status({ install: failed }));
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    expect(
      await screen.findByText("The download failed: connection reset. Resume to try again."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Resume download" }));
    expect(f.api.install).toHaveBeenCalledExactlyOnceWith("m1");
  });

  it("shows a cancelled install as resumable", async () => {
    installFakeApi();
    const f = fake({}, status({ install: { ...running, cancelled: true } }));
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    expect(
      await screen.findByText("The download was cancelled. Resume to continue."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Resume download" })).toBeInTheDocument();
  });

  it("keeps retention disabled until save audio is on, then writes the mapped value", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const f = fake({}, status({}, { installed: true }));
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    const retention = await screen.findByLabelText("Keep saved audio");
    expect(retention).toBeDisabled();
    expect(screen.getByText(/never uploaded, about 15 MB per hour/)).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Save audio on this device" }));
    await waitFor(() => expect(retention).toBeEnabled());
    await user.selectOptions(retention, "manual");
    await waitFor(() =>
      expect(f.api.setSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ retention: "manual", saveAudio: null }),
      ),
    );
    await user.selectOptions(retention, "90d");
    await waitFor(() =>
      expect(f.api.setSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ retention: "90d" }),
      ),
    );
  });

  it("shows a failed write in an alert and keeps the switch at the stored value", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const f = fake({}, status({}, { installed: true }));
    f.api.setSettings.mockRejectedValueOnce("disk is full");
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    const save = await screen.findByRole("switch", { name: "Save audio on this device" });
    await user.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save this setting: disk is full",
    );
    expect(save).not.toBeChecked();
  });

  it("states the network exposure in both languages, next to the switch", async () => {
    installFakeApi();
    const f = fake();
    const { unmount } = renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    expect(await screen.findByText(en.dictationSettings.securityBody)).toBeInTheDocument();
    expect(en.dictationSettings.securityBody).toMatch(/every network interface/);
    unmount();
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />, {
      locale: "es",
      theme: "system",
    });
    expect(await screen.findByText(es.dictationSettings.securityBody)).toBeInTheDocument();
    expect(es.dictationSettings.securityBody).toMatch(/todas las interfaces de red/);
  });

  it("mentions the microphone prompt", async () => {
    installFakeApi();
    renderWithProviders(<DictationSettingsCard api={fake().api} pollMs={POLL} />);
    expect(await screen.findByText(/asks for microphone access/)).toBeInTheDocument();
  });
});
