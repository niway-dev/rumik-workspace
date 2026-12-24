import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectOverlayContract } from "@rumik/web-ui/testing";
import { describe, expect, it, vi } from "vitest";
import en from "../../../../../packages/i18n/messages/en.json";
import es from "../../../../../packages/i18n/messages/es.json";
import type {
  DictationSettings,
  DictationSettingsPatch,
  InstallStatus,
  SttStatus,
  SystemAudioSupport,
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
    models: [{ ...MODEL, ...model }],
    engine: { state: "notInstalled" },
    install: null,
    catalogProblems: [],
    ...over,
  };
}

const running: InstallStatus = {
  file: "model.onnx",
  doneBytes: 335_000_000,
  totalBytes: 670_000_000,
  error: null,
  cancelled: false,
};

function fake(
  initial: Partial<DictationSettings> = {},
  sttStatus: SttStatus = status(),
  support: SystemAudioSupport = { supported: true, reason: null },
) {
  let stored: DictationSettings = {
    enabled: false,
    modelId: "m1",
    saveAudio: false,
    retention: "30d",
    meetingEnabled: false,
    meetingConsentAccepted: false,
    silenceAutoStop: true,
    ...initial,
  };
  let current = sttStatus;
  const api = {
    getSettings: vi.fn(async () => stored),
    setSettings: vi.fn(async (patch: DictationSettingsPatch) => {
      // Like the Rust store: the mode is on only while the consent stands.
      const consent = patch.meetingConsentAccepted ?? stored.meetingConsentAccepted;
      stored = {
        enabled: patch.enabled ?? stored.enabled,
        modelId: patch.modelId ?? stored.modelId,
        saveAudio: patch.saveAudio ?? stored.saveAudio,
        retention: patch.retention ?? stored.retention,
        meetingEnabled: (patch.meetingEnabled ?? stored.meetingEnabled) && consent,
        meetingConsentAccepted: consent,
        silenceAutoStop: patch.silenceAutoStop ?? stored.silenceAutoStop,
      };
      return stored;
    }),
    status: vi.fn(async () => current),
    install: vi.fn(async (_modelId: string): Promise<unknown> => null),
    cancelInstall: vi.fn(async (): Promise<unknown> => null),
    meetingSupport: vi.fn(async () => support),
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

    f.setStatus(status({}, { installed: true }));
    expect(await screen.findByText("Runs on this device.")).toBeInTheDocument();
    expect(screen.getByText("Installed")).toBeInTheDocument();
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

  it("keeps the keyboard contract of its lists, and Escape changes nothing", async () => {
    installFakeApi();
    const f = fake({ enabled: true, saveAudio: true }, status({}, { installed: true }));
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    const retention = await screen.findByRole("button", { name: "Keep saved audio" });
    await waitFor(() => expect(retention).not.toHaveAttribute("aria-disabled"));
    await expectOverlayContract({
      source: "apps/desktop-tauri/src/features/settings/dictation-settings-parts.tsx",
      trigger: () => retention,
      overlay: () => screen.queryByRole("listbox"),
    });
    expect(f.api.setSettings).not.toHaveBeenCalled();
  });

  it("keeps retention blocked until save audio is on, then writes the mapped value from the keyboard", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const f = fake({ enabled: true }, status({}, { installed: true }));
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    const retention = await screen.findByRole("button", { name: "Keep saved audio" });
    expect(retention).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText(en.dictationSettings.retentionHintOff)).toBeVisible();
    expect(screen.getByText(/never uploaded, about 15 MB per hour/)).toBeInTheDocument();
    await user.click(retention);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    await user.click(screen.getByRole("switch", { name: "Save audio on this device" }));
    await waitFor(() => expect(retention).not.toHaveAttribute("aria-disabled"));
    expect(
      screen.getByText(en.dictationSettings.retention30d, { selector: "button" }),
    ).toBeVisible();
    retention.focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("listbox")).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(f.api.setSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ retention: "manual", saveAudio: null }),
      ),
    );
    expect(await screen.findByText(en.dictationSettings.retentionHintManual)).toBeVisible();
    expect(retention).toHaveFocus();

    await user.click(retention);
    await user.click(screen.getByRole("option", { name: "90 days" }));
    await waitFor(() =>
      expect(f.api.setSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ retention: "90d" }),
      ),
    );
    await user.click(retention);
    await user.click(screen.getByRole("option", { name: "7 days" }));
    await waitFor(() =>
      expect(f.api.setSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ retention: "7d" }),
      ),
    );
    await user.click(retention);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("dims the body and blocks turning things on while dictation is off", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const f = fake({ saveAudio: false }, status({}, { installed: true }));
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    const save = await screen.findByRole("switch", { name: "Save audio on this device" });
    expect(save).toHaveAttribute("aria-disabled", "true");
    await user.click(save);
    expect(f.api.setSettings).not.toHaveBeenCalled();
    expect(screen.getByRole("switch", { name: "Dictation" })).toBeEnabled();
  });

  it("shows the silence limits and Never once auto-stop is off", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const f = fake({ enabled: true });
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    const voice = (await screen.findByRole("rowheader", { name: "Voice" })).closest("tr")!;
    expect(voice).toHaveTextContent("5 min10 min");
    expect(screen.getByRole("rowheader", { name: "Meeting" }).closest("tr")).toHaveTextContent(
      "15 min20 min",
    );
    expect(screen.getByRole("rowheader", { name: "Paused" }).closest("tr")).toHaveTextContent(
      "No warning60 min",
    );
    await user.click(screen.getByRole("switch", { name: "Auto-stop" }));
    await waitFor(() => expect(voice).toHaveTextContent("5 minNever"));
    expect(screen.getByRole("rowheader", { name: "Paused" }).closest("tr")).toHaveTextContent(
      "No warningNever",
    );
  });

  it("shows a failed write in an alert and keeps the switch at the stored value", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const f = fake({ enabled: true }, status({}, { installed: true }));
    f.api.setSettings.mockRejectedValueOnce("disk is full");
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    const save = await screen.findByRole("switch", { name: "Save audio on this device" });
    await user.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save this setting: disk is full",
    );
    expect(save).not.toBeChecked();
  });

  it("shows no network exposure notice: the engine has no listener", async () => {
    installFakeApi();
    const f = fake();
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    await screen.findByRole("switch", { name: "Dictation" });
    expect(screen.queryByText(/network interface/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Network exposure/i)).not.toBeInTheDocument();
  });

  describe("meeting mode", () => {
    const meetingSwitch = () => screen.findByRole("switch", { name: "Meeting mode" });

    it("is off by default, reads state only, and shows no consent or hints", async () => {
      installFakeApi();
      const f = fake({ enabled: true });
      renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
      expect(await meetingSwitch()).not.toBeChecked();
      expect(f.api.setSettings).not.toHaveBeenCalled();
      expect(screen.queryByText(en.dictationSettings.meetingConsentTitle)).not.toBeInTheDocument();
      expect(screen.queryByText(/Use headphones/)).not.toBeInTheDocument();
    });

    it("asks for the participant consent first and writes nothing until it is accepted", async () => {
      installFakeApi();
      const user = userEvent.setup();
      const f = fake({ enabled: true });
      renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
      await user.click(await meetingSwitch());
      expect(screen.getByText(en.dictationSettings.meetingConsentTitle)).toBeVisible();
      expect(screen.getByText(en.dictationSettings.meetingConsentBody)).toBeVisible();
      expect(f.api.setSettings).not.toHaveBeenCalled();
      expect(await meetingSwitch()).not.toBeChecked();

      await user.click(screen.getByRole("button", { name: "Not now" }));
      expect(screen.queryByText(en.dictationSettings.meetingConsentTitle)).not.toBeInTheDocument();
      expect(f.api.setSettings).not.toHaveBeenCalled();
    });

    it("accepting the consent turns the mode on in one write and shows the hints", async () => {
      installFakeApi();
      const user = userEvent.setup();
      const f = fake({ enabled: true });
      renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
      await user.click(await meetingSwitch());
      await user.click(screen.getByRole("button", { name: "I will tell the participants" }));
      await waitFor(() =>
        expect(screen.getByRole("switch", { name: "Meeting mode" })).toBeChecked(),
      );
      expect(f.api.setSettings).toHaveBeenCalledTimes(1);
      expect(f.api.setSettings).toHaveBeenCalledWith(
        expect.objectContaining({ meetingConsentAccepted: true, meetingEnabled: true }),
      );
      expect(screen.getByText(/Use headphones/)).toBeVisible();
      expect(screen.getByText(/asks for permission to record system audio/)).toBeVisible();
      expect(screen.queryByText(en.dictationSettings.meetingConsentTitle)).not.toBeInTheDocument();
    });

    it("once the consent stands, the switch needs no new consent", async () => {
      installFakeApi();
      const user = userEvent.setup();
      const f = fake({ enabled: true, meetingConsentAccepted: true });
      renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
      await user.click(await meetingSwitch());
      await waitFor(() =>
        expect(screen.getByRole("switch", { name: "Meeting mode" })).toBeChecked(),
      );
      expect(screen.queryByText(en.dictationSettings.meetingConsentTitle)).not.toBeInTheDocument();
      expect(f.api.setSettings).toHaveBeenCalledWith(
        expect.objectContaining({ meetingEnabled: true, meetingConsentAccepted: null }),
      );
      await user.click(screen.getByRole("switch", { name: "Meeting mode" }));
      await waitFor(() =>
        expect(screen.getByRole("switch", { name: "Meeting mode" })).not.toBeChecked(),
      );
      expect(screen.getByText(en.dictationSettings.meetingConsentAccepted)).toBeVisible();
    });

    it("withdrawing the consent turns the mode off in the same write", async () => {
      installFakeApi();
      const user = userEvent.setup();
      const f = fake({ enabled: true, meetingEnabled: true, meetingConsentAccepted: true });
      renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
      expect(await meetingSwitch()).toBeChecked();
      await user.click(screen.getByRole("button", { name: "Withdraw consent" }));
      await waitFor(() =>
        expect(screen.getByRole("switch", { name: "Meeting mode" })).not.toBeChecked(),
      );
      expect(f.api.setSettings).toHaveBeenCalledWith(
        expect.objectContaining({ meetingConsentAccepted: false, meetingEnabled: null }),
      );
      expect(screen.queryByRole("button", { name: "Withdraw consent" })).not.toBeInTheDocument();
      expect(screen.queryByText(/Use headphones/)).not.toBeInTheDocument();
    });

    it("stays disabled with the reason when this machine cannot capture system audio", async () => {
      installFakeApi();
      const f = fake({ enabled: true }, status(), {
        supported: false,
        reason: "System audio capture needs macOS 14.6 or later.",
      });
      renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
      expect(
        await screen.findByText(
          "Meeting mode is not available here: System audio capture needs macOS 14.6 or later.",
        ),
      ).toBeVisible();
      expect(screen.getByRole("switch", { name: "Meeting mode" })).toBeDisabled();
    });

    it("needs dictation on first, and says so", async () => {
      installFakeApi();
      const f = fake({ enabled: false });
      renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
      expect(await meetingSwitch()).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByText(en.dictationSettings.meetingNeedsDictation)).toBeVisible();
    });

    it("says the consent and the headphones advice in both languages", () => {
      for (const messages of [en, es]) {
        expect(messages.dictationSettings.meetingConsentBody.length).toBeGreaterThan(80);
        expect(messages.dictationSettings.meetingHeadphones.length).toBeGreaterThan(20);
      }
      expect(en.dictationSettings.meetingConsentBody).toMatch(/Tell everyone/);
      expect(es.dictationSettings.meetingConsentBody).toMatch(/Avisa a todos/);
    });
  });

  it("mentions the microphone prompt", async () => {
    installFakeApi();
    renderWithProviders(<DictationSettingsCard api={fake().api} pollMs={POLL} />);
    expect(await screen.findByText(/your system asks for it/)).toBeInTheDocument();
  });

  it("toggles auto-stop after prolonged silence on and writes the setting", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const f = fake({ enabled: true });
    renderWithProviders(<DictationSettingsCard api={f.api} pollMs={POLL} />);
    const toggle = await screen.findByRole("switch", { name: "Auto-stop" });
    expect(toggle).toBeChecked();
    expect(screen.getByText(en.dictationSettings.silenceAutoStopHint)).toBeVisible();
    await user.click(toggle);
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "Auto-stop" })).not.toBeChecked(),
    );
    expect(f.api.setSettings).toHaveBeenCalledWith(
      expect.objectContaining({ silenceAutoStop: false }),
    );
    await user.click(screen.getByRole("switch", { name: "Auto-stop" }));
    await waitFor(() =>
      expect(f.api.setSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ silenceAutoStop: true }),
      ),
    );
  });

  it("has the silence guard copy in both languages", () => {
    for (const messages of [en, es]) {
      expect(messages.dictationSettings.silenceAutoStopLabel.length).toBeGreaterThan(4);
      expect(messages.dictationSettings.silenceAutoStopHint.length).toBeGreaterThan(40);
      expect(messages.notes.recording.pauseRecording.length).toBeGreaterThan(3);
      expect(messages.notes.recording.resumeRecording.length).toBeGreaterThan(3);
      expect(messages.notes.recording.pausedVoice.length).toBeGreaterThan(3);
      expect(messages.notes.recording.pausedMeeting.length).toBeGreaterThan(3);
      expect(messages.dictation.autoStopped.length).toBeGreaterThan(10);
      expect(messages.dictation.pauseFailed).toContain("{reason}");
      expect(messages.dictation.resumeFailed).toContain("{reason}");
      expect(messages.dictation.muteFailed).toContain("{reason}");
      expect(messages.dictation.keepFailed).toContain("{reason}");
      expect(messages.notes.afterRecordingPlaceholder.length).toBeGreaterThan(3);
    }
  });
});
