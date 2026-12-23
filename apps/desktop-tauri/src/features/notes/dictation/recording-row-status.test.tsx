import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { DictationPhase } from "@/bindings";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { DictationProvider } from "./dictation-provider";
import { fakeDictationApi } from "./fake-dictation-api";
import { RecordingRowStatus } from "./recording-row-status";

function setup(locale: "en" | "es" = "en") {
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
      <RecordingRowStatus />
    </DictationProvider>,
    { locale, theme: "system" },
  );
  return fake;
}

const CASES: Array<[DictationPhase, string, string]> = [
  ["starting", "Starting · 00:00", "Iniciando · 00:00"],
  ["listening", "Recording · 00:00", "Grabando · 00:00"],
  ["paused", "Paused · 01:21", "En pausa · 01:21"],
  ["draining", "Finishing · 01:21", "Terminando · 01:21"],
];

describe("RecordingRowStatus", () => {
  it.each(CASES)("says what the %s recording is doing, with its clock", async (phase, en, es) => {
    for (const [locale, text] of [
      ["en", en],
      ["es", es],
    ] as const) {
      const t = setup(locale);
      await waitFor(() => expect(t.listenerCount()).toBeGreaterThan(0));
      act(() =>
        t.emitState(phase, {
          elapsedMs: phase === "starting" || phase === "listening" ? 0 : 81000,
        }),
      );
      expect(await screen.findByText(text)).toBeTruthy();
      document.body.innerHTML = "";
    }
  });

  it("renders nothing while no recording runs", async () => {
    const t = setup();
    await waitFor(() => expect(t.listenerCount()).toBeGreaterThan(0));
    act(() => t.emitState("idle"));
    expect(document.body.textContent).toBe("");
  });
});
