import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { DictationIndicator } from "./dictation-indicator";
import { DictationNoteStatus } from "./dictation-note-status";
import { NOTE_BODY_LIMIT_BYTES } from "@rumik/sync-react";
import { DictationProvider, useDictation } from "./dictation-provider";
import { fakeDictationApi } from "./fake-dictation-api";

const notes = vi.hoisted(() => ({
  rows: [
    {
      id: "n1",
      title: "Standup",
      mode: "quick",
      tags: [],
      createdAt: new Date(2026, 11, 22, 15, 13).getTime(),
    },
  ],
}));

vi.mock("@rumik/sync-react", async (original) => ({
  ...(await original<typeof import("@rumik/sync-react")>()),
  useNotes: () => notes.rows,
}));

function setup(children: ReactNode, pillShown = false) {
  installFakeApi();
  const fake = fakeDictationApi();
  const onOpenNote = vi.fn();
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
      <DictationIndicator onOpenNote={onOpenNote} pillShown={pillShown} />
      {children}
    </DictationProvider>,
  );
  return { ...fake, onOpenNote };
}

describe("DictationIndicator", () => {
  beforeEach(() => {
    notes.rows = [{ id: "n1", title: "Standup", mode: "quick", tags: [], createdAt: 0 }];
  });

  it("shows nothing while idle", async () => {
    const t = setup(null);
    await waitFor(() => expect(t.api.status).toHaveBeenCalled());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows words, the note title and a stop button while listening, without the badge", async () => {
    const user = userEvent.setup();
    const t = setup(null);
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => t.emitState("listening"));
    const region = await screen.findByRole("status", { name: "Dictation" });
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveTextContent("Dictating");
    expect(screen.queryByText("Saving audio")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Open note: Standup" }));
    expect(t.onOpenNote).toHaveBeenCalledWith("n1");
    await user.click(screen.getByRole("button", { name: "Stop dictation" }));
    expect(t.api.stop).toHaveBeenCalledTimes(1);
  });

  it("shows a paused session with an amber dot and no stop-only disappearance, even without the pill", async () => {
    const t = setup(null);
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => t.emitState("paused", { mode: "meeting", elapsedMs: 2_000 }));
    const region = await screen.findByRole("status", { name: "Meeting" });
    expect(region).toHaveTextContent("Paused · mic and call audio off");
    expect(screen.getByRole("button", { name: "Stop meeting" })).toBeInTheDocument();
  });

  it("shows the Saving audio badge only while a recorder runs", async () => {
    const t = setup(null);
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => t.emitState("listening", { savingAudio: true }));
    expect(await screen.findByText("Saving audio")).toBeInTheDocument();
    act(() => t.emitState("listening", { savingAudio: false }));
    await waitFor(() => expect(screen.queryByText("Saving audio")).toBeNull());
  });

  it("shows an error as text and lets it be dismissed", async () => {
    const user = userEvent.setup();
    const t = setup(null);
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => t.emitState("error", { error: "no microphone" }));
    expect(await screen.findByText("Dictation stopped: no microphone")).toBeInTheDocument();
    expect(screen.queryByText("Dictating")).toBeNull();
    await user.click(screen.getByRole("button", { name: /Dismiss/ }));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });

  it("shows localized pause and resume refusal notices with their reason", async () => {
    const user = userEvent.setup();
    const t = setup(null);
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => {
      t.emitState("paused", { elapsedMs: 1_000 });
      t.emitNotice("pauseFailed", "not listening");
    });
    const text = "Could not pause dictation: not listening";
    expect(await screen.findByText(text)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: `Dismiss: ${text}` }));
    expect(screen.queryByText(text)).toBeNull();
  });

  it("says a stop from the tray menu failed while the recording is still on", async () => {
    const t = setup(null, true);
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => {
      t.emitState("listening", { elapsedMs: 1_000 });
      t.emitNotice("stopFailed", "");
    });
    expect(
      await screen.findByText(
        "Could not stop the recording, so it may still be running: the microphone has not answered yet. This may still take effect when it does",
      ),
    ).toBeInTheDocument();
  });

  it("lists notices from the Rust core and dismisses them one by one", async () => {
    const user = userEvent.setup();
    const t = setup(null);
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => {
      t.emitState("listening");
      t.emitNotice("device", "The microphone changed.");
      t.emitNotice("gap", "A stretch of audio is silent.");
    });
    expect(await screen.findByText("The microphone changed.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss: The microphone changed." }));
    expect(screen.queryByText("The microphone changed.")).toBeNull();
    expect(screen.getByText("A stretch of audio is silent.")).toBeInTheDocument();
  });

  it("names an untitled note by the date it was made", async () => {
    notes.rows = [
      {
        id: "n1",
        title: "",
        mode: "quick",
        tags: [],
        createdAt: new Date(2026, 11, 22, 15, 13).getTime(),
      },
    ];
    const t = setup(null);
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => t.emitState("listening"));
    expect(
      await screen.findByRole("button", { name: "Open note: Note · Dec 22, 15:13" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Untitled note")).toBeNull();
  });

  it("leaves a healthy session to the pill when the shell shows it", async () => {
    const t = setup(null, true);
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => t.emitState("listening"));
    await waitFor(() => expect(t.api.status).toHaveBeenCalled());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("still shows an error and notices when the pill shows the session", async () => {
    const user = userEvent.setup();
    const t = setup(null, true);
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => {
      t.emitState("listening");
      t.emitNotice("device", "The microphone changed.");
    });
    expect(await screen.findByText("The microphone changed.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss: The microphone changed." }));
    expect(screen.queryByRole("status")).toBeNull();

    act(() => t.emitState("error", { error: "no microphone" }));
    expect(await screen.findByText("Dictation stopped: no microphone")).toBeInTheDocument();
  });
});

describe("DictationNoteStatus", () => {
  it("reports listening, errors and the near-limit notice on the target note only", async () => {
    const t = setup(
      <>
        <DictationNoteStatus noteId="n1" onOpenNote={() => {}} />
        <DictationNoteStatus noteId="other" onOpenNote={() => {}} />
      </>,
    );
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => {
      t.emitState("listening");
      t.emitNotice("nearLimit", "x");
    });
    expect(await screen.findAllByText("Dictating into this note")).toHaveLength(1);
    // Once in the global indicator (dismissable) and once on the note being dictated into.
    expect(
      screen.getAllByText("This note is almost full; dictation will continue in a new part."),
    ).toHaveLength(2);
    act(() => t.emitState("error", { error: "device lost" }));
    expect(await screen.findAllByText("Dictation could not run: device lost")).toHaveLength(1);
  });

  it("says nothing about the state while the recording card is shown, but still reports a failure", async () => {
    installFakeApi();
    const fake = fakeDictationApi();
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
        <DictationNoteStatus noteId="n1" onOpenNote={() => {}} cardShown />
      </DictationProvider>,
    );
    await waitFor(() => expect(fake.listenerCount()).toBeGreaterThan(0));
    for (const phase of ["starting", "listening", "paused", "draining"] as const) {
      for (const mode of ["meeting", "dictation"] as const) {
        act(() => fake.emitState(phase, { mode }));
        expect(screen.queryByRole("status")).toBeNull();
      }
    }
    act(() => fake.emitState("error", { error: "device lost" }));
    expect(await screen.findByText("Dictation could not run: device lost")).toBeTruthy();
  });

  it("links the parts of a note that rolled over", async () => {
    const user = userEvent.setup();
    const onOpenNote = vi.fn();
    installFakeApi();
    const fake = fakeDictationApi();
    let dictation!: ReturnType<typeof useDictation>;
    function Probe() {
      dictation = useDictation();
      return null;
    }
    renderWithProviders(
      <DictationProvider
        api={fake.api}
        profileKey={() => "abc.db"}
        createContinuationNote={async () => "cont-1"}
        openNote={() => {}}
        noteTitle={() => "Plan"}
        isViewing={() => false}
        teardownMs={10}
        stopTimeoutMs={10}
      >
        <Probe />
        <DictationNoteStatus noteId="n1" onOpenNote={onOpenNote} />
        <DictationNoteStatus noteId="cont-1" onOpenNote={onOpenNote} />
      </DictationProvider>,
    );
    await waitFor(() => expect(fake.listenerCount()).toBe(5));
    act(() => {
      // A full note: the sink reports a body at the cap, so the next phrase rolls over.
      dictation.registerSink("n1", {
        appendParagraph: () => true,
        bodyBytes: () => NOTE_BODY_LIMIT_BYTES,
      });
      fake.emitState("listening");
      fake.emitSegment("more words");
    });
    await user.click(await screen.findByRole("button", { name: "Open next part" }));
    expect(onOpenNote).toHaveBeenCalledWith("cont-1");
    await user.click(screen.getByRole("button", { name: "Open previous part" }));
    expect(onOpenNote).toHaveBeenCalledWith("n1");
  });
});
