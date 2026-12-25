/**
 * `main.tsx` picks one lazy entry per window. A mock factory runs only when its module is
 * imported, so it tells whether a window evaluated the other window's code.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const originalUrl = window.location.href;
const mountRecorderPanel = vi.fn();
const bootstrap = vi.fn(async () => {});
const panelEvaluated = vi.fn();
const bootstrapEvaluated = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.doMock("../../features/recorder-panel/panel-entry", () => {
    panelEvaluated();
    return { mountRecorderPanel };
  });
  vi.doMock("../bootstrap", () => {
    bootstrapEvaluated();
    return { bootstrap };
  });
});

afterEach(() => {
  window.history.replaceState(null, "", originalUrl);
});

it("mounts only the panel in the recorder window", async () => {
  window.history.replaceState(null, "", "/?window=recorder&frame=flush");

  await import("../../main");

  await vi.waitFor(() => expect(mountRecorderPanel).toHaveBeenCalledOnce());
  expect(bootstrapEvaluated).not.toHaveBeenCalled();
});

it("boots the app, without the panel, in any other window", async () => {
  window.history.replaceState(null, "", "/");

  await import("../../main");

  await vi.waitFor(() => expect(bootstrap).toHaveBeenCalledOnce());
  expect(panelEvaluated).not.toHaveBeenCalled();
});
