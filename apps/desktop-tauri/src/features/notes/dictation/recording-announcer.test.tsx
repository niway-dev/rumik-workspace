import { act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { DictationProvider } from "./dictation-provider";
import { fakeDictationApi } from "./fake-dictation-api";
import { RecordingAnnouncer } from "./recording-announcer";

afterEach(() => vi.useRealTimers());

function setup() {
  installFakeApi();
  const fake = fakeDictationApi();
  const view = renderWithProviders(
    <DictationProvider
      api={fake.api}
      profileKey={() => "abc.db"}
      createContinuationNote={async () => "cont"}
      openNote={() => {}}
      noteTitle={() => ""}
      isViewing={() => true}
    >
      <RecordingAnnouncer />
    </DictationProvider>,
  );
  const region = view.container.querySelector("[data-recording-announcer]")!;
  return { ...fake, region };
}

it("is there, silent, before anything is recorded", () => {
  const { region } = setup();
  expect(region).toHaveAttribute("aria-live", "polite");
  expect(region).toBeEmptyDOMElement();
});

it("says that a recording started, paused, resumed and stopped, once each", async () => {
  const t = setup();
  await waitFor(() => expect(t.listenerCount()).toBeGreaterThan(0));
  act(() => t.emitState("starting"));
  expect(t.region).toBeEmptyDOMElement();
  act(() => t.emitState("listening"));
  expect(t.region).toHaveTextContent("Recording started");
  act(() => t.emitState("paused"));
  expect(t.region).toHaveTextContent("Recording paused");
  act(() => t.emitState("listening"));
  expect(t.region).toHaveTextContent("Recording resumed");
  act(() => t.emitState("draining"));
  expect(t.region).toHaveTextContent("Recording resumed");
  act(() => t.emitState("idle"));
  expect(t.region).toHaveTextContent("Recording stopped");
});

describe("the warning that it will stop by itself", () => {
  const silent = (stopInMs: number | null) => ({
    silence: { silentMs: 60_000, stopInMs },
  });

  it("is read once while it lasts, and again when it comes back", async () => {
    const t = setup();
    await waitFor(() => expect(t.listenerCount()).toBeGreaterThan(0));
    act(() => t.emitState("listening"));
    act(() => t.emitState("listening", silent(300_000)));
    expect(t.region).toHaveTextContent("5 minutes");
    const first = t.region.firstElementChild;
    act(() => t.emitState("listening", silent(299_000)));
    expect(t.region.firstElementChild).toBe(first);
    act(() => t.emitState("listening", { silence: null }));
    act(() => t.emitState("listening", silent(300_000)));
    expect(t.region).toHaveTextContent("5 minutes");
    expect(t.region.firstElementChild).not.toBe(first);
  });

  it("says that no speech is heard when the automatic stop is off", async () => {
    const t = setup();
    await waitFor(() => expect(t.listenerCount()).toBeGreaterThan(0));
    act(() => t.emitState("listening"));
    act(() => t.emitState("listening", silent(null)));
    expect(t.region).toHaveTextContent("No speech heard. The recording keeps going.");
  });

  it("is repeated when one minute is left", async () => {
    const t = setup();
    await waitFor(() => expect(t.listenerCount()).toBeGreaterThan(0));
    vi.useFakeTimers();
    act(() => t.emitState("listening"));
    act(() => t.emitState("listening", silent(300_000)));
    act(() => void vi.advanceTimersByTime(239_000));
    expect(t.region).toHaveTextContent("5 minutes");
    act(() => void vi.advanceTimersByTime(2_000));
    expect(t.region).toHaveTextContent(/one minute|1 minute/i);
    const said = t.region.firstElementChild;
    // An event that arrives a little late moves the stop time forward.
    act(() => t.emitState("listening", silent(60_500)));
    act(() => void vi.advanceTimersByTime(2_000));
    expect(t.region.firstElementChild).toBe(said);
  });
});
