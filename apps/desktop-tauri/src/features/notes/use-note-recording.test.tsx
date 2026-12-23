import { act, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nRoot } from "@/app/i18n-root";
import { SettingsProvider } from "@/app/settings-context";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { DictationProvider, useDictation } from "./dictation/dictation-provider";
import { fakeDictationApi } from "./dictation/fake-dictation-api";
import { RecordingSegment } from "./dictation/recording-segment";
import { useNoteRecording } from "./use-note-recording";

type Fake = ReturnType<typeof fakeDictationApi>;

beforeEach(() => void installFakeApi());

const provide = (fake: Fake, children: ReactNode) => (
  <DictationProvider
    api={fake.api}
    profileKey={() => "abc.db"}
    createContinuationNote={async () => "cont-1"}
    openNote={() => {}}
    noteTitle={() => ""}
    isViewing={() => true}
    teardownMs={20}
    stopTimeoutMs={20}
  >
    {children}
  </DictationProvider>
);

const content = {
  type: "doc",
  content: [
    {
      type: "recordingBlock",
      attrs: { recordingId: "rec-1", title: "Standup", durationMs: 30_000 },
    },
  ],
};

function setup(options: Parameters<typeof fakeDictationApi>[0]) {
  const fake = fakeDictationApi(options);
  const handle = { current: { getContent: () => content } as never };
  const view = renderHook(
    () => ({ recording: useNoteRecording("n1", handle), dictation: useDictation() }),
    {
      wrapper: ({ children }) => (
        <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
          <I18nRoot>{provide(fake, children)}</I18nRoot>
        </SettingsProvider>
      ),
    },
  );
  return { fake, view };
}

describe("recording from a note", () => {
  it.each([
    ["voice", { enabled: false }, "Dictation is off. Turn it on in Settings.", true],
    ["meeting", {}, "Meeting mode is off. Turn it on in Settings.", true],
    [
      "meeting",
      { meeting: { enabled: true, supported: false, reason: "No system audio here." } },
      "No system audio here.",
      false,
    ],
  ] as const)(
    "starts nothing for %s the member cannot run",
    async (kind, options, why, settings) => {
      const { fake, view } = setup(options);
      await act(() => view.result.current.recording.record(kind));
      expect(view.result.current.recording.refusal).toEqual({ message: why, settings });
      expect(fake.api.start).not.toHaveBeenCalled();
      expect(fake.api.startMeeting).not.toHaveBeenCalled();
    },
  );

  it("continues a recording under its title and after its length", async () => {
    const { fake, view } = setup({ meeting: { enabled: true, supported: true, reason: null } });
    await act(() => view.result.current.recording.record("meeting", "rec-1"));
    expect(fake.api.startMeeting).toHaveBeenCalledWith("n1", "abc.db");
    expect(view.result.current.dictation.snapshot).toMatchObject({
      recordingId: "rec-1",
      recordingTitle: "Standup",
      baseMs: 30_000,
    });
  });

  it("refuses a second recording while one runs", async () => {
    const { fake, view } = setup({ enabled: true });
    await waitFor(() => expect(fake.listenerCount()).toBe(5));
    act(() => fake.emitState("listening"));
    await act(() => view.result.current.recording.record("voice"));
    expect(view.result.current.recording.refusal?.message).toContain("already running");
    expect(fake.api.start).not.toHaveBeenCalled();
  });
});

describe("title-bar recording segment", () => {
  it("shows only while a recording runs, leads to its note and stops it", async () => {
    const fake = fakeDictationApi();
    const onOpenNote = vi.fn();
    renderWithProviders(provide(fake, <RecordingSegment onOpenNote={onOpenNote} />));
    await waitFor(() => expect(fake.listenerCount()).toBe(5));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    act(() => fake.emitState("listening", { mode: "meeting" }));
    await userEvent.click(screen.getByRole("button", { name: "Open the note" }));
    expect(onOpenNote).toHaveBeenCalledWith("n1");
    await userEvent.click(screen.getByRole("button", { name: "Stop and save" }));
    expect(fake.api.stop).toHaveBeenCalled();
    act(() => fake.emitState("idle"));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("pauses and resumes from the pill and shows the amber paused state", async () => {
    const fake = fakeDictationApi();
    renderWithProviders(provide(fake, <RecordingSegment onOpenNote={() => {}} />));
    await waitFor(() => expect(fake.listenerCount()).toBe(5));
    act(() => fake.emitState("listening", { mode: "meeting", elapsedMs: 2_000 }));
    await userEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(fake.api.pause).toHaveBeenCalledTimes(1);

    act(() => fake.emitState("paused", { mode: "meeting", elapsedMs: 2_000, savingAudio: false }));
    expect(screen.getByText("Paused")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(fake.api.resume).toHaveBeenCalledTimes(1);
    act(() => fake.emitState("idle"));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("title-bar recording segment, microphone and keep rules", () => {
  it("offers mute only for a meeting, shows it pressed and disables it while paused", async () => {
    const fake = fakeDictationApi();
    renderWithProviders(provide(fake, <RecordingSegment onOpenNote={() => {}} />));
    await waitFor(() => expect(fake.listenerCount()).toBe(5));
    act(() => fake.emitState("listening", { mode: "dictation" }));
    expect(
      screen.queryByRole("button", { name: /Mute in this recording/ }),
    ).not.toBeInTheDocument();

    act(() => fake.emitState("listening", { mode: "meeting" }));
    const mute = screen.getByRole("button", { name: /Mute in this recording/ });
    expect(mute).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(mute);
    expect(fake.api.setMicMuted).toHaveBeenCalledWith(true);

    act(() => fake.emitState("listening", { mode: "meeting", micMuted: true }));
    expect(screen.getByRole("button", { name: "Record my microphone again" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    act(() => fake.emitState("paused", { mode: "meeting", micMuted: false, elapsedMs: 1_000 }));
    expect(screen.getByRole("button", { name: "The microphone is already off" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("shows the countdown instead of the clock while silent with auto-stop", async () => {
    const fake = fakeDictationApi();
    renderWithProviders(provide(fake, <RecordingSegment onOpenNote={() => {}} />));
    await waitFor(() => expect(fake.listenerCount()).toBe(5));
    act(() => fake.emitState("listening", { silence: { silentMs: 1_000, stopInMs: 272_000 } }));
    expect(screen.getByText(/stops in 04:/)).toBeInTheDocument();
  });
});
