import { beforeEach, describe, expect, it, vi } from "vitest";
import { PANEL_EVENTS } from "./protocol";

const bus = vi.hoisted(() => ({
  emitted: [] as string[],
  finish: [] as Array<() => void>,
}));

vi.mock("@tauri-apps/api/event", () => ({
  emit: async (name: string) => void bus.emitted.push(name),
  listen: (_name: string) =>
    new Promise<() => void>((resolve) => bus.finish.push(() => resolve(() => {}))),
}));

import { createTauriPanelTransport } from "./panel-transport";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("panel transport", () => {
  beforeEach(() => {
    bus.emitted.length = 0;
    bus.finish.length = 0;
  });

  it("asks for a snapshot only once every listener is really registered", async () => {
    const transport = createTauriPanelTransport();
    transport.onSnapshot(() => {});
    transport.onReply(() => {});
    transport.ready(true);
    await settle();
    bus.finish[0]!();
    await settle();
    expect(bus.emitted).toEqual([]);
    bus.finish[1]!();
    await settle();
    expect(bus.emitted).toEqual([PANEL_EVENTS.ready]);
  });
});
