import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const convex = vi.hoisted(() => ({ query: vi.fn(), urls: [] as string[] }));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    constructor(url: string) {
      convex.urls.push(url);
    }
    query = convex.query;
  },
}));

import { useGoogleEnabled } from "../use-google-enabled";

beforeEach(() => {
  convex.query.mockReset();
  convex.urls.length = 0;
});

describe("useGoogleEnabled", () => {
  it("is false until the server answers, then true when Google is configured", async () => {
    convex.query.mockResolvedValue({ google: true });
    const { result } = renderHook(() => useGoogleEnabled("https://a.convex.cloud"));
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
    expect(convex.urls).toEqual(["https://a.convex.cloud"]);
  });

  it("stays false when the deployment has no Google credentials", async () => {
    convex.query.mockResolvedValue({ google: false });
    const { result } = renderHook(() => useGoogleEnabled("https://a.convex.cloud"));
    await waitFor(() => expect(convex.query).toHaveBeenCalled());
    expect(result.current).toBe(false);
  });

  it("stays false when the query fails", async () => {
    convex.query.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useGoogleEnabled("https://a.convex.cloud"));
    await waitFor(() => expect(convex.query).toHaveBeenCalled());
    expect(result.current).toBe(false);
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
  });
});
