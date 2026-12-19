import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { DictationIndicator } from "./dictation-indicator";
import { DictationNoteStatus } from "./dictation-note-status";
import { DictationProvider } from "./dictation-provider";
import { fakeDictationApi } from "./fake-dictation-api";
import { MeetingControls } from "./meeting-controls";

vi.mock("@rumik/sync-react", async (original) => ({
  ...(await original<typeof import("@rumik/sync-react")>()),
  useNotes: () => [{ id: "n1", title: "Standup", mode: "quick", tags: [] }],
}));

function setup(meeting: { enabled: boolean; supported: boolean; reason: string | null }) {
  installFakeApi();
  const fake = fakeDictationApi({ enabled: true, meeting });
  renderWithProviders(
    <DictationProvider
      api={fake.api}
      profileKey={() => "abc.db"}
      createContinuationNote={async () => "cont"}
      openNote={() => {}}
      noteTitle={() => ""}
      isViewing={() => true}
      teardownMs={10}
      stopTimeoutMs={10}
    >
      <DictationIndicator onOpenNote={() => {}} />
      <DictationNoteStatus noteId="n1" onOpenNote={() => {}} />
      <MeetingControls noteId="n1" />
    </DictationProvider>,
  );
  return fake;
}

describe("MeetingControls", () => {
  it("shows nothing while meeting mode is off", async () => {
    const t = setup({ enabled: false, supported: true, reason: null });
    await waitFor(() => expect(t.api.meetingAvailability).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Start meeting" })).toBeNull();
  });

  it("explains why a machine that cannot capture system audio gets no button", async () => {
    setup({ enabled: true, supported: false, reason: "macOS 14.6 or later is required." });
    expect(await screen.findByText("macOS 14.6 or later is required.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start meeting" })).toBeNull();
  });

  it("shows nothing for an unsupported machine that gave no reason", async () => {
    const t = setup({ enabled: true, supported: false, reason: null });
    await waitFor(() => expect(t.api.meetingAvailability).toHaveBeenCalled());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("starts a meeting in the note, then stops it, labelling the status as a meeting", async () => {
    const user = userEvent.setup();
    const t = setup({ enabled: true, supported: true, reason: null });
    await user.click(await screen.findByRole("button", { name: "Start meeting" }));
    expect(t.api.startMeeting).toHaveBeenCalledExactlyOnceWith("n1", "abc.db");
    expect(t.api.start).not.toHaveBeenCalled();

    await waitFor(() => expect(t.listenerCount()).toBe(3));
    act(() => t.emitState("listening", { mode: "meeting" }));
    expect(await screen.findByRole("status", { name: "Meeting" })).toHaveTextContent(
      "Capturing the meeting",
    );
    expect(
      screen.getByText("Capturing the meeting: your microphone is Me, the system audio is Them"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start meeting" })).toBeNull();

    // One stop button in the global indicator and one beside the note.
    const stops = screen.getAllByRole("button", { name: "Stop meeting" });
    expect(stops).toHaveLength(2);
    await user.click(stops[1]!);
    expect(t.api.stop).toHaveBeenCalledTimes(1);
  });

  it("offers no start while dictation runs", async () => {
    const t = setup({ enabled: true, supported: true, reason: null });
    await screen.findByRole("button", { name: "Start meeting" });
    await waitFor(() => expect(t.listenerCount()).toBe(3));
    act(() => t.emitState("listening", { mode: "dictation" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Start meeting" })).toBeNull());
  });
});
