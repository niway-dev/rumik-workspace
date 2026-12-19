import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEEP_LINK_DRAIN_GRACE_MS, useDeepLinks, type DeepLinkSource } from "./use-deep-links";

function source(pending: string[]) {
  let emit: (url: string) => void = () => {};
  const value: DeepLinkSource = {
    listen: async (handler) => {
      emit = handler;
      return () => {};
    },
    takePending: async () => pending,
  };
  return { value, emit: (url: string) => emit(url) };
}

describe("useDeepLinks", () => {
  it("handles a URL seen on both the listener and the pending inbox once", async () => {
    const onUrl = vi.fn();
    const link = source(["rumik://notes/new"]);
    // The URL arrives on the event path while the inbox is still being drained.
    link.value.takePending = async () => {
      link.emit("rumik://notes/new");
      return ["rumik://notes/new"];
    };
    renderHook(() => useDeepLinks(onUrl, link.value));
    await waitFor(() => expect(onUrl).toHaveBeenCalledTimes(1));
  });

  it("drops the event copy of a URL the inbox just delivered, then delivers repeats", async () => {
    const onUrl = vi.fn();
    const link = source(["rumik://notes/new"]);
    renderHook(() => useDeepLinks(onUrl, link.value));
    await waitFor(() => expect(onUrl).toHaveBeenCalledTimes(1));
    // Rust emits right after parking: the event lands once the drain is over.
    link.emit("rumik://notes/new");
    expect(onUrl).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + DEEP_LINK_DRAIN_GRACE_MS + 1);
    link.emit("rumik://notes/new");
    link.emit("rumik://notes/new");
    expect(onUrl).toHaveBeenCalledTimes(3);
  });
});

afterEach(() => vi.useRealTimers());
