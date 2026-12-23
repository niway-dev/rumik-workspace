import { act, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import {
  DictationProvider,
  useDictationActions,
  type DictationActions,
} from "./dictation-provider";
import { fakeDictationApi } from "./fake-dictation-api";
import { useLiveRecording } from "./use-live-recording";

describe("useLiveRecording", () => {
  it("follows the partials of its own note and renders nothing else for them", async () => {
    const fake = fakeDictationApi({ enabled: true });
    const renders = { actions: 0, other: 0 };
    let actions!: DictationActions;
    let live: ReturnType<typeof useLiveRecording> = null;
    function Recorded() {
      live = useLiveRecording("n1");
      return null;
    }
    function Other() {
      useLiveRecording("n2");
      renders.other += 1;
      return null;
    }
    function Acting() {
      actions = useDictationActions();
      renders.actions += 1;
      return null;
    }
    installFakeApi();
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
        <Recorded />
        <Other />
        <Acting />
      </DictationProvider>,
    );
    await waitFor(() => expect(fake.api.status).toHaveBeenCalled());
    await act(async () => {
      await actions.recordInNote("n1", "voice");
    });
    await act(async () => fake.emitState("listening"));
    await waitFor(() => expect(live).not.toBeNull());
    const before = { ...renders };

    await act(async () => fake.emitPartial("hello"));
    expect(live!.partial).toEqual({ speaker: "me", text: "hello", atMs: null });
    await act(async () => fake.emitPartial("hello there"));
    expect(live!.partial?.text).toBe("hello there");
    expect(renders).toEqual(before);
  });

  it("keeps the block of a paused session, with its frozen clock and drops the silence band", async () => {
    const fake = fakeDictationApi({ enabled: true });
    let actions!: DictationActions;
    let live: ReturnType<typeof useLiveRecording> = null;
    function Recorded() {
      live = useLiveRecording("n1");
      actions = useDictationActions();
      return null;
    }
    installFakeApi();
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
        <Recorded />
      </DictationProvider>,
    );
    await waitFor(() => expect(fake.api.status).toHaveBeenCalled());
    await act(async () => {
      await actions.recordInNote("n1", "voice");
    });
    await act(async () => fake.emitState("listening", { elapsedMs: 1_000 }));
    await act(async () =>
      fake.emitState("listening", {
        elapsedMs: 1_000,
        silence: { silentMs: 4_000, stopInMs: null },
      }),
    );
    expect(live!.silence).toMatchObject({ stopAt: null });
    expect(live!.resumedAt).not.toBeNull();

    await act(async () => fake.emitState("paused", { elapsedMs: 2_000 }));
    expect(live).toMatchObject({
      phase: "paused",
      elapsedMs: 2_000,
      resumedAt: null,
      silence: null,
    });
  });
});
