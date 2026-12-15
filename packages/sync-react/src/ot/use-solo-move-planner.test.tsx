import { renderHook } from "@testing-library/react";
import type { EditorState } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import type { SoloMoveContext } from "./block-move-solo";
import type { SocketConnection } from "./socket-freshness";
import { useSoloMovePlanner } from "./use-solo-move-planner";

const state = { plugins: [] } as unknown as EditorState;
const soloContext = (over: Partial<SoloMoveContext> = {}): SoloMoveContext => ({
  state,
  readOnly: false,
  online: true,
  collaboration: "solo",
  ...over,
});

const socket = (open = true) => {
  const live = { isWebSocketConnected: open, connectionCount: 1 };
  const connection: SocketConnection = { connectionState: () => ({ ...live }) };
  return { connection, set: (next: boolean) => (live.isWebSocketConnected = next) };
};

describe("useSoloMovePlanner", () => {
  it("opens for a solo writer on an open socket", () => {
    const { connection } = socket();
    const { result } = renderHook(() => useSoloMovePlanner(() => soloContext(), connection));
    expect(result.current.availability()).toEqual({ enabled: true });
  });

  it("refuses with the browser online but the Convex socket closed, without a render", () => {
    const { connection, set } = socket();
    const { result } = renderHook(() =>
      useSoloMovePlanner(() => soloContext({ online: true }), connection),
    );
    expect(result.current.availability()).toEqual({ enabled: true });

    set(false);

    expect(result.current.availability()).toEqual({ enabled: false, reason: "offline" });

    set(true);
    expect(result.current.availability()).toEqual({ enabled: true });
  });

  it("keeps the host's own refusals and stays closed without an editor", () => {
    const { connection } = socket();
    const { result, rerender } = renderHook(
      ({ context }: { context: SoloMoveContext | null }) =>
        useSoloMovePlanner(() => context, connection),
      { initialProps: { context: null as SoloMoveContext | null } },
    );
    expect(result.current.availability()).toEqual({ enabled: false, reason: "unproven" });

    rerender({ context: soloContext({ collaboration: "live" }) });
    expect(result.current.availability()).toEqual({
      enabled: false,
      reason: "collaboration-unproven",
    });
  });

  it("fails closed when the socket cannot be read", () => {
    const connection: SocketConnection = {
      connectionState: () => {
        throw new Error("torn down");
      },
    };
    const { result } = renderHook(() => useSoloMovePlanner(() => soloContext(), connection));
    expect(result.current.availability()).toEqual({ enabled: false, reason: "offline" });
  });
});
