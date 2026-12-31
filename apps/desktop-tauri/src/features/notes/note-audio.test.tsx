import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectOverlayContract } from "@rumik/web-ui/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoteAudioDto } from "@/bindings";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { DictationProvider } from "./dictation/dictation-provider";
import { fakeDictationApi } from "./dictation/fake-dictation-api";
import { NoteAudioParts, useNoteAudio, type NoteAudioApi, type NoteAudioState } from "./note-audio";

function part(over: Partial<NoteAudioDto> = {}): NoteAudioDto {
  return {
    audioId: "a1",
    partIndex: 0,
    durationMs: 65_000,
    bytes: 1_200_000,
    createdAt: Date.UTC(2026, 11, 1),
    expiresAt: Date.UTC(2027, 0, 5, 12),
    hasPeaks: true,
    channelMode: "mono",
    ...over,
  };
}

type FakeNodeRecord = {
  connections: { dest: unknown; output?: number | undefined; input?: number | undefined }[];
  disconnect(): void;
  connect(dest: unknown, output?: number, input?: number): unknown;
};

class FakeNode implements FakeNodeRecord {
  connections: FakeNodeRecord["connections"] = [];
  connect(dest: unknown, output?: number, input?: number) {
    this.connections.push({ dest, output, input });
    return dest;
  }
  disconnect() {
    this.connections = [];
  }
}
class FakeGainNode extends FakeNode {
  gain = { value: 1 };
}

function installFakeAudioContext() {
  const contexts: FakeAudioContext[] = [];
  class FakeAudioContext {
    state = "suspended";
    destination = new FakeNode();
    sources: FakeNode[] = [];
    splitters: FakeNode[] = [];
    gains: FakeGainNode[] = [];
    mergers: FakeNode[] = [];
    resume = vi.fn(async () => {
      this.state = "running";
    });
    close = vi.fn(async () => {});
    constructor() {
      contexts.push(this);
    }
    createMediaElementSource() {
      const node = new FakeNode();
      this.sources.push(node);
      return node;
    }
    createChannelSplitter() {
      const node = new FakeNode();
      this.splitters.push(node);
      return node;
    }
    createGain() {
      const node = new FakeGainNode();
      this.gains.push(node);
      return node;
    }
    createChannelMerger() {
      const node = new FakeNode();
      this.mergers.push(node);
      return node;
    }
  }
  const original = (globalThis as { AudioContext?: unknown }).AudioContext;
  (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
  return {
    contexts,
    restore: () => {
      if (original === undefined) delete (globalThis as { AudioContext?: unknown }).AudioContext;
      else (globalThis as { AudioContext?: unknown }).AudioContext = original;
    },
  };
}

afterEach(() => {
  delete (globalThis as { AudioContext?: unknown }).AudioContext;
});

function fakeAudio(initial: NoteAudioDto[]) {
  let parts = initial;
  const api = {
    list: vi.fn(async (_profileKey: string, _noteId: string) => parts),
    peaks: vi.fn(async (_profileKey: string, _audioId: string) => [0, 127, 64, 10]),
    remove: vi.fn(async (_profileKey: string, _noteId: string): Promise<unknown> => {
      parts = [];
      return 1;
    }),
    retranscribe: vi.fn(async (_profileKey: string, audioId: string) => [
      { speaker: "me", text: `heard ${audioId}`, offsetMs: 1000 },
    ]),
    path: vi.fn(
      async (_profileKey: string, audioId: string): Promise<string | null> =>
        `/audio/${audioId}.opus`,
    ),
  } satisfies NoteAudioApi;
  return { api, set: (next: NoteAudioDto[]) => (parts = next) };
}

function Harness({
  audio,
  profileKey,
  onTranscribePart,
}: {
  audio: ReturnType<typeof fakeAudio>;
  profileKey: string | null;
  onTranscribePart?: (part: NoteAudioDto) => Promise<void>;
}) {
  return (
    <NoteAudioParts
      audio={useNoteAudio("n1", profileKey, audio.api)}
      {...(onTranscribePart === undefined ? {} : { onTranscribePart })}
    />
  );
}

function setup(
  audio: ReturnType<typeof fakeAudio>,
  profileKey: string | null = "abc.db",
  onTranscribePart?: (part: NoteAudioDto) => Promise<void>,
) {
  const dictation = fakeDictationApi();
  installFakeApi();
  const view = renderWithProviders(
    <DictationProvider
      api={dictation.api}
      profileKey={() => "abc.db"}
      createContinuationNote={async () => "c"}
      openNote={() => {}}
      noteTitle={() => ""}
      isViewing={() => true}
    >
      <Harness
        audio={audio}
        profileKey={profileKey}
        {...(onTranscribePart === undefined ? {} : { onTranscribePart })}
      />
    </DictationProvider>,
  );
  return { ...dictation, view };
}

describe("NoteAudio", () => {
  it("renders nothing and runs only the list command for a note without audio", async () => {
    const audio = fakeAudio([]);
    const t = setup(audio);
    await waitFor(() => expect(audio.api.list).toHaveBeenCalledTimes(1));
    expect(t.view.container.querySelector("section")).toBeNull();
    expect(audio.api.peaks).not.toHaveBeenCalled();
    expect(audio.api.remove).not.toHaveBeenCalled();
  });

  it("runs no command without an open replica", async () => {
    const audio = fakeAudio([part()]);
    setup(audio, null);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(audio.api.list).not.toHaveBeenCalled();
  });

  it("lists each part with its details and a player that only carries the audio id", async () => {
    const audio = fakeAudio([part(), part({ audioId: "a2", partIndex: 1, expiresAt: null })]);
    const t = setup(audio);
    expect(await screen.findByText(/^Part 1 · 1:05 · 1\.2 MB · expires on /)).toBeInTheDocument();
    expect(screen.getByText("Part 2 · 1:05 · 1.2 MB · kept")).toBeInTheDocument();
    const players = [...t.view.container.querySelectorAll("audio")];
    expect(players).toHaveLength(2);
    expect(players[0]?.getAttribute("preload")).toBe("metadata");
    expect(players[0]?.getAttribute("crossorigin")).toBe("anonymous");
    expect(players[0]?.getAttribute("src")).toMatch(
      /^(rumik-audio:\/\/localhost|http:\/\/rumik-audio\.localhost)\/a1$/,
    );
    expect(t.view.container.innerHTML).not.toMatch(/\.ogg|\/home\/|[A-Z]:\\/);
  });

  it("says the audio is not linked to a recording block", async () => {
    setup(fakeAudio([part()]));
    expect(
      await screen.findByText("Saved audio on this device (not linked to a recording block)"),
    ).toBeInTheDocument();
  });

  it("copies where a part is stored, and says so when its file is gone", async () => {
    const writeText = vi.fn(async () => {});
    const audio = fakeAudio([part()]);
    setup(audio);
    const copy = await screen.findByRole("button", { name: "Copy audio path" });
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await userEvent.click(copy);
    expect(await screen.findByRole("button", { name: "Audio path copied" })).toBeInTheDocument();
    expect(audio.api.path).toHaveBeenCalledExactlyOnceWith("abc.db", "a1");
    expect(writeText).toHaveBeenCalledExactlyOnceWith("/audio/a1.opus");
    expect(
      await screen.findByRole("button", { name: "Copy audio path" }, { timeout: 4000 }),
    ).toBeInTheDocument();
    audio.api.path.mockResolvedValue(null);
    await userEvent.click(copy);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The audio path could not be copied.",
    );
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it("offers no transcribe button unless the host can make a block of a part", async () => {
    setup(fakeAudio([part()]));
    await screen.findByText(/^Part 1/);
    expect(screen.queryByRole("button", { name: "Transcribe to block" })).toBeNull();
  });

  it("transcribes a part into a block, and says so while it waits", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const onTranscribePart = vi.fn(async (_part: NoteAudioDto) => pending);
    setup(fakeAudio([part()]), "abc.db", onTranscribePart);
    await user.click(await screen.findByRole("button", { name: "Transcribe to block" }));
    expect(onTranscribePart).toHaveBeenCalledTimes(1);
    expect(onTranscribePart.mock.calls[0]?.[0]).toMatchObject({ audioId: "a1" });
    expect(await screen.findByRole("button", { name: "Transcribing…" })).toBeDisabled();
    release();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Transcribe to block" })).toBeEnabled(),
    );
  });

  it("keeps the audio and says so when a part cannot be transcribed", async () => {
    const user = userEvent.setup();
    const failing = vi.fn(async (_part: NoteAudioDto) => {
      throw new Error("no model");
    });
    setup(fakeAudio([part()]), "abc.db", failing);
    await user.click(await screen.findByRole("button", { name: "Transcribe to block" }));
    expect(
      await screen.findByText("This audio could not be transcribed into a recording block."),
    ).toBeInTheDocument();
    expect(screen.getByText(/^Part 1/)).toBeInTheDocument();
  });

  it("hands the host a way to transcribe one saved part again", async () => {
    const audio = fakeAudio([part()]);
    let state: NoteAudioState | null = null;
    function Probe() {
      state = useNoteAudio("n1", "abc.db", audio.api);
      return null;
    }
    renderWithProviders(
      <DictationProvider
        api={fakeDictationApi().api}
        profileKey={() => "abc.db"}
        createContinuationNote={async () => "c"}
        openNote={() => {}}
        noteTitle={() => ""}
        isViewing={() => true}
      >
        <Probe />
      </DictationProvider>,
    );
    await waitFor(() => expect(state).not.toBeNull());
    expect(await state!.retranscribe("a1")).toEqual([
      { speaker: "me", text: "heard a1", offsetMs: 1000 },
    ]);
    expect(audio.api.retranscribe).toHaveBeenCalledWith("abc.db", "a1");
  });

  it("draws a hidden waveform from the peaks", async () => {
    const t = setup(fakeAudio([part()]));
    await screen.findByText(/^Part 1/);
    await waitFor(() => expect(t.view.container.querySelector("svg rect")).not.toBeNull());
    const svg = t.view.container.querySelector("svg");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    expect(svg?.querySelectorAll("rect")).toHaveLength(4);
  });

  it("shows a short message when the audio can no longer be played", async () => {
    const t = setup(fakeAudio([part()]));
    await screen.findByText(/^Part 1/);
    act(() => {
      t.view.container.querySelector("audio")?.dispatchEvent(new Event("error"));
    });
    expect(await screen.findByText("This audio is no longer available.")).toBeInTheDocument();
  });

  it("keeps the keyboard contract of the delete question, and Escape deletes nothing", async () => {
    const audio = fakeAudio([part()]);
    setup(audio);
    await screen.findByRole("button", { name: "Delete audio" });
    await expectOverlayContract({
      source: "apps/desktop-tauri/src/features/notes/note-audio.tsx",
      trigger: () => screen.getByRole("button", { name: "Delete audio" }),
      overlay: () => screen.queryByRole("alertdialog"),
      modal: true,
    });
    expect(audio.api.remove).not.toHaveBeenCalled();
  });

  it("confirms before deleting, says the text is kept, then refreshes the list", async () => {
    const user = userEvent.setup();
    const audio = fakeAudio([part()]);
    const t = setup(audio);
    await user.click(await screen.findByRole("button", { name: "Delete audio" }));
    expect(audio.api.remove).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("The text is kept.");
    await user.click(
      within(dialog.parentElement as HTMLElement).getByRole("button", { name: "Keep audio" }),
    );
    expect(audio.api.remove).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Delete audio" }));
    await user.click(screen.getByRole("button", { name: "Delete audio" }));
    expect(audio.api.remove).toHaveBeenCalledExactlyOnceWith("abc.db", "n1");
    await waitFor(() => expect(t.view.container.querySelector("section")).toBeNull());
  });

  it("is disabled while this note is dictated, and reloads when dictation stops", async () => {
    const audio = fakeAudio([part()]);
    const t = setup(audio);
    const del = await screen.findByRole("button", { name: "Delete audio" });
    expect(del).toBeEnabled();
    const lists = audio.api.list.mock.calls.length;
    act(() => t.emitState("listening", { noteId: "n1" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Delete audio" })).toBeDisabled(),
    );

    audio.set([part(), part({ audioId: "a2", partIndex: 1 })]);
    act(() => t.emitState("idle"));
    expect(await screen.findByText(/^Part 2/)).toBeInTheDocument();
    expect(audio.api.list.mock.calls.length).toBeGreaterThan(lists);
    expect(screen.getByRole("button", { name: "Delete audio" })).toBeEnabled();
  });

  it("stays enabled while another note is dictated", async () => {
    const t = setup(fakeAudio([part()]));
    await screen.findByRole("button", { name: "Delete audio" });
    act(() => t.emitState("listening", { noteId: "other" }));
    expect(screen.getByRole("button", { name: "Delete audio" })).toBeEnabled();
  });

  it("shows a failed delete in an alert and keeps the player", async () => {
    const user = userEvent.setup();
    const audio = fakeAudio([part()]);
    audio.api.remove.mockRejectedValueOnce("note is busy");
    setup(audio);
    await user.click(await screen.findByRole("button", { name: "Delete audio" }));
    await user.click(screen.getByRole("button", { name: "Delete audio" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not delete the audio: note is busy",
    );
    expect(screen.getByText(/^Part 1/)).toBeInTheDocument();
  });

  it("shows no channel control for mono parts", async () => {
    installFakeAudioContext();
    setup(fakeAudio([part({ channelMode: "mono" })]));
    await screen.findByText(/^Part 1/);
    expect(screen.queryByRole("group", { name: "Playback channels" })).toBeNull();
  });

  it("routes a stereo part through Web Audio: Both, Me and Them", async () => {
    const user = userEvent.setup();
    const fake = installFakeAudioContext();
    try {
      setup(fakeAudio([part({ channelMode: "stereo" })]));
      const group = await screen.findByRole("group", { name: "Playback channels" });
      const both = within(group).getByRole("button", { name: "Both" });
      const me = within(group).getByRole("button", { name: "Me" });
      const them = within(group).getByRole("button", { name: "Them" });
      expect(both).toHaveAttribute("aria-pressed", "true");
      await waitFor(() => expect(fake.contexts).toHaveLength(1));
      const context = fake.contexts[0]!;
      expect(context.sources).toHaveLength(1);
      expect(context.splitters).toHaveLength(1);
      expect(context.gains).toHaveLength(2);
      expect(context.mergers).toHaveLength(1);
      const [left, right] = context.gains;
      const [splitter] = context.splitters;
      const [merger] = context.mergers;
      const [source] = context.sources;
      expect(source!.connections).toContainEqual({
        dest: splitter,
        output: undefined,
        input: undefined,
      });
      expect(splitter!.connections).toContainEqual({ dest: left, output: 0, input: undefined });
      expect(splitter!.connections).toContainEqual({ dest: right, output: 1, input: undefined });
      expect(merger!.connections).toContainEqual({
        dest: context.destination,
        output: undefined,
        input: undefined,
      });
      expect(left!.gain.value).toBe(1);
      expect(right!.gain.value).toBe(1);
      expect(left!.connections.map((c) => c.input)).toEqual([0]);
      expect(right!.connections.map((c) => c.input)).toEqual([1]);

      await user.click(me);
      expect(me).toHaveAttribute("aria-pressed", "true");
      expect(left!.gain.value).toBe(1);
      expect(right!.gain.value).toBe(0);
      expect(left!.connections.map((c) => c.input)).toEqual([0, 1]);
      expect(right!.connections).toEqual([]);

      await user.click(them);
      expect(left!.gain.value).toBe(0);
      expect(right!.gain.value).toBe(1);
      expect(left!.connections).toEqual([]);
      expect(right!.connections.map((c) => c.input)).toEqual([0, 1]);
    } finally {
      fake.restore();
    }
  });

  it("degrades to the plain player when AudioContext is absent", async () => {
    setup(fakeAudio([part({ channelMode: "stereo" })]));
    // jsdom has no AudioContext: the player still renders and the control is hidden.
    expect(await screen.findByText(/^Part 1/)).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Playback channels" })).toBeNull();
  });
});
