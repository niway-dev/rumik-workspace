import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { DictationSink } from "./dictation-controller";
import { DictationProvider, useDictation } from "./dictation-provider";
import { fakeDictationApi } from "./fake-dictation-api";

function setup(options: { profileKey?: string | null; enabled?: boolean } = {}) {
  const fake = fakeDictationApi({ enabled: options.enabled ?? false });
  const openNote = vi.fn<(noteId: string) => void>();
  const createContinuationNote = vi.fn(async () => "cont-1");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <DictationProvider
      api={fake.api}
      profileKey={() => (options.profileKey === undefined ? "abc.db" : options.profileKey)}
      createContinuationNote={createContinuationNote}
      openNote={openNote}
      noteTitle={() => ""}
      isViewing={() => true}
      teardownMs={20}
      stopTimeoutMs={20}
    >
      {children}
    </DictationProvider>
  );
  const view = renderHook(() => useDictation(), { wrapper });
  return { ...fake, openNote, view };
}

class Sink implements DictationSink {
  texts: string[] = [];
  appendParagraph(text: string) {
    this.texts.push(text);
    return true;
  }
  bodyBytes() {
    return 100;
  }
}

describe("DictationProvider", () => {
  it("mounts without recording or reading any setting", async () => {
    const t = setup();
    await waitFor(() => expect(t.api.status).toHaveBeenCalled());
    expect(t.api.start).not.toHaveBeenCalled();
    expect(t.api.stop).not.toHaveBeenCalled();
    expect(t.api.cancel).not.toHaveBeenCalled();
    expect(t.api.isEnabled).not.toHaveBeenCalled();
    expect(t.view.result.current.snapshot.phase).toBe("idle");
  });

  it("starts into a note with the open replica's key and stops on the second press", async () => {
    const t = setup();
    await act(() => t.view.result.current.toggleInNote("n1"));
    expect(t.api.start).toHaveBeenCalledExactlyOnceWith("n1", "abc.db");
    act(() => t.emitState("listening"));
    expect(t.view.result.current.snapshot.phase).toBe("listening");
    await act(() => t.view.result.current.toggleInNote("n1"));
    expect(t.api.stop).toHaveBeenCalledTimes(1);
    act(() => t.emitState("idle"));
  });

  it("reports a start that has no open replica as an error and keeps the note", async () => {
    const t = setup({ profileKey: null });
    await act(() => t.view.result.current.toggleInNote("n1"));
    expect(t.api.start).not.toHaveBeenCalled();
    expect(t.view.result.current.snapshot.error).toBe("The workspace is not open yet.");
  });

  it("resumes a paused session on toggle instead of starting a new one", async () => {
    const t = setup();
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => {
      t.emitState("listening", { elapsedMs: 1_000 });
      t.emitState("paused", { elapsedMs: 1_000 });
    });
    await act(() => t.view.result.current.toggleInNote("other"));
    expect(t.api.resume).toHaveBeenCalledTimes(1);
    expect(t.api.start).not.toHaveBeenCalled();
  });

  it("hands dictated text to the registered sink", async () => {
    const t = setup();
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    const sink = new Sink();
    let unregister = () => {};
    act(() => {
      unregister = t.view.result.current.registerSink("n1", sink);
    });
    act(() => {
      t.emitState("listening");
      t.emitSegment("hello there");
    });
    await waitFor(() => expect(sink.texts).toEqual(["hello there"]));
    unregister();
  });

  it("reads the enabled setting as off when it cannot be read", async () => {
    const t = setup({ enabled: true });
    expect(await t.view.result.current.isEnabled()).toBe(true);
    t.api.isEnabled.mockRejectedValueOnce(new Error("ipc"));
    expect(await t.view.result.current.isEnabled()).toBe(false);
  });

  it("sign-out stops, cancels a session that did not end and disposes", async () => {
    const t = setup();
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => t.emitState("listening"));
    t.view.unmount();
    await waitFor(() => expect(t.api.cancel).toHaveBeenCalledTimes(1));
    expect(t.api.stop).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(t.listenerCount()).toBe(0));
  });

  it("an idle shell leaving cancels nothing", async () => {
    const t = setup();
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    t.view.unmount();
    await waitFor(() => expect(t.listenerCount()).toBe(0));
    expect(t.api.cancel).not.toHaveBeenCalled();
    expect(t.api.stop).not.toHaveBeenCalled();
  });

  it("keeps unflushed text by opening its note before the controller is disposed", async () => {
    const t = setup();
    await waitFor(() => expect(t.listenerCount()).toBe(5));
    act(() => {
      t.emitState("listening");
      t.emitSegment("not delivered yet");
    });
    t.view.unmount();
    await waitFor(() => expect(t.openNote).toHaveBeenCalledExactlyOnceWith("n1"));
    await waitFor(() => expect(t.listenerCount()).toBe(0));
  });
});
