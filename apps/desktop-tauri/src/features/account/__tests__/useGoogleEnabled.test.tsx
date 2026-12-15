import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const convex = vi.hoisted(() => ({ query: vi.fn(), urls: [] as string[] }));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    constructor(url: string) {
      convex.urls.push(url);
    }
    query = convex.query;
  },
}));

import { GOOGLE_PROBE_RETRY_MS, useGoogleEnabled } from "../use-google-enabled";

beforeEach(() => {
  convex.query.mockReset();
  convex.urls.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useGoogleEnabled", () => {
  it("is false until the server answers, then true when Google is configured", async () => {
    convex.query.mockResolvedValue({ google: true });
    const { result } = renderHook(() => useGoogleEnabled("https://a.convex.cloud"));
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
    expect(convex.urls).toEqual(["https://a.convex.cloud"]);
  });

  it("stays false, and does not retry, when the deployment has no Google credentials", async () => {
    vi.useFakeTimers();
    convex.query.mockResolvedValue({ google: false });
    const { result } = renderHook(() => useGoogleEnabled("https://a.convex.cloud"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(result.current).toBe(false);
    expect(convex.query).toHaveBeenCalledTimes(1);
  });

  it("stays false while the query fails, then turns true when a retry succeeds", async () => {
    vi.useFakeTimers();
    convex.query.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ google: true });
    const { result } = renderHook(() => useGoogleEnabled("https://a.convex.cloud"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(convex.query).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GOOGLE_PROBE_RETRY_MS[0]);
    });
    expect(convex.query).toHaveBeenCalledTimes(2);
    expect(result.current).toBe(true);
  });

  it("probes again as soon as the network comes back", async () => {
    vi.useFakeTimers();
    convex.query.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ google: true });
    const { result } = renderHook(() => useGoogleEnabled("https://a.convex.cloud"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current).toBe(false);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current).toBe(true);
    expect(convex.query).toHaveBeenCalledTimes(2);
  });

  it("stops probing once unmounted", async () => {
    vi.useFakeTimers();
    convex.query.mockRejectedValue(new Error("offline"));
    const { unmount } = renderHook(() => useGoogleEnabled("https://a.convex.cloud"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    unmount();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(convex.query).toHaveBeenCalledTimes(1);
  });

  it("drops the previous server's answer when the server changes", async () => {
    convex.query.mockResolvedValueOnce({ google: true });
    const { result, rerender } = renderHook(({ url }) => useGoogleEnabled(url), {
      initialProps: { url: "https://a.convex.cloud" },
    });
    await waitFor(() => expect(result.current).toBe(true));
    convex.query.mockReturnValueOnce(new Promise(() => {}));
    rerender({ url: "https://b.convex.cloud" });
    expect(result.current).toBe(false);
    await waitFor(() =>
      expect(convex.urls).toEqual(["https://a.convex.cloud", "https://b.convex.cloud"]),
    );
  });
});
