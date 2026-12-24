import { act, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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
