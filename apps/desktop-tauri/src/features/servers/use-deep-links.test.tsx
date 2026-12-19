import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useDeepLinks, type DeepLinkSource } from "./use-deep-links";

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

  it("delivers a repeated identical URL after the drain: a shortcut pressed twice acts twice", async () => {
    const onUrl = vi.fn();
    const link = source([]);
    renderHook(() => useDeepLinks(onUrl, link.value));
    await waitFor(() => expect(link.value.takePending).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 0));
    link.emit("rumik://notes/new");
    link.emit("rumik://notes/new");
    expect(onUrl).toHaveBeenCalledTimes(2);
  });
});
