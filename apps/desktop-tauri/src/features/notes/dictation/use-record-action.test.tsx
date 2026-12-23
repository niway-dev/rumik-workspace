import { act, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { DictationProvider, useDictation } from "./dictation-provider";
import { fakeDictationApi } from "./fake-dictation-api";
import { useRecordAction } from "./use-record-action";

function setup(enabled: boolean) {
  const fake = fakeDictationApi({ enabled });
  const openNewNote = vi.fn();
  const recordNewNote = vi.fn();
  const shell = ({ children }: { children: ReactNode }) => (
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
      {children}
    </DictationProvider>
  );
  let current!: { press: () => void; dictation: ReturnType<typeof useDictation> };
  function Probe() {
    const press = useRecordAction({ openNewNote, recordNewNote });
    const dictation = useDictation();
    current = { press, dictation };
    return null;
  }
  installFakeApi();
  renderWithProviders(
    shell({
      children: <Probe />,
    }),
  );
  return { ...fake, openNewNote, recordNewNote, get: () => current };
}

describe("useRecordAction", () => {
  it("while dictation is off it opens a note, says so and never starts", async () => {
    const t = setup(false);
    await waitFor(() => expect(t.api.status).toHaveBeenCalled());
    act(() => t.get().press());
    await waitFor(() => expect(t.openNewNote).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(t.get().dictation.snapshot.notices.map((entry) => entry.kind)).toEqual(["off"]),
    );
    expect(t.recordNewNote).not.toHaveBeenCalled();
    expect(t.api.start).not.toHaveBeenCalled();
    expect(t.api.stop).not.toHaveBeenCalled();
  });

  it("when enabled it asks the screen to record into a new note", async () => {
    const t = setup(true);
    await waitFor(() => expect(t.api.status).toHaveBeenCalled());
    act(() => t.get().press());
    await waitFor(() => expect(t.recordNewNote).toHaveBeenCalledTimes(1));
    expect(t.openNewNote).not.toHaveBeenCalled();
    // The screen starts dictation itself, through toggleInNote.
    expect(t.api.start).not.toHaveBeenCalled();
  });

  it("a second press while listening stops and creates nothing", async () => {
    const t = setup(true);
    await waitFor(() => expect(t.api.status).toHaveBeenCalled());
    await waitFor(() => expect(t.api.status.mock.results.length).toBeGreaterThan(0));
    await act(async () => {
      await t.get().dictation.toggleInNote("n1");
    });
    act(() => t.emitState("listening"));
    act(() => t.get().press());
    await waitFor(() => expect(t.api.stop).toHaveBeenCalledTimes(1));
    expect(t.recordNewNote).not.toHaveBeenCalled();
    expect(t.openNewNote).not.toHaveBeenCalled();
    expect(t.api.isEnabled).not.toHaveBeenCalled();
  });

  it("a second press while paused resumes the same session and creates nothing", async () => {
    const t = setup(true);
    await waitFor(() => expect(t.api.status).toHaveBeenCalled());
    await act(async () => {
      await t.get().dictation.toggleInNote("n1");
    });
    act(() => t.emitState("listening", { elapsedMs: 2_000 }));
    act(() => t.emitState("paused", { elapsedMs: 2_000 }));
    act(() => t.get().press());
    await waitFor(() => expect(t.api.resume).toHaveBeenCalledTimes(1));
    expect(t.api.start).toHaveBeenCalledTimes(1);
    expect(t.api.isEnabled).not.toHaveBeenCalled();
    expect(t.recordNewNote).not.toHaveBeenCalled();
    expect(t.openNewNote).not.toHaveBeenCalled();
  });

  it("does not interrupt a session that is still opening or finishing", async () => {
    const t = setup(true);
    await waitFor(() => expect(t.api.status).toHaveBeenCalled());
    act(() => t.emitState("draining"));
    act(() => t.get().press());
    await Promise.resolve();
    expect(t.recordNewNote).not.toHaveBeenCalled();
    expect(t.openNewNote).not.toHaveBeenCalled();
    expect(t.api.stop).not.toHaveBeenCalled();
  });

  it.each([
    ["listening", ["listening"]],
    ["paused", ["listening", "paused"]],
  ] as const)(
    "starts no second session when one is %s after the setting was read",
    async (_, phases) => {
      const t = setup(true);
      await waitFor(() => expect(t.api.status).toHaveBeenCalled());
      let answer!: (enabled: boolean) => void;
      t.api.isEnabled.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      act(() => t.get().press());
      act(() => {
        for (const phase of phases) t.emitState(phase);
      });
      await act(async () => answer(true));
      expect(t.recordNewNote).not.toHaveBeenCalled();
      expect(t.openNewNote).not.toHaveBeenCalled();
      expect(t.api.stop).not.toHaveBeenCalled();
    },
  );
});
