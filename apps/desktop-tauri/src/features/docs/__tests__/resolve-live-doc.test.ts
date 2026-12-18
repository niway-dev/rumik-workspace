import { describe, expect, it, vi } from "vitest";
import { resolveLiveDoc } from "../resolve-live-doc";

describe("resolveLiveDoc", () => {
  it("shows the live doc without asking the replica", () => {
    const replica = vi.fn(() => ({ id: "stale" }));
    expect(resolveLiveDoc({ id: "live" }, replica)).toEqual({ id: "live" });
    expect(replica).not.toHaveBeenCalled();
  });

  it("keeps null distinct: an unreadable doc is not loading and not the replica copy", () => {
    const replica = vi.fn(() => ({ id: "stale" }));
    expect(resolveLiveDoc(null, replica)).toBeNull();
    expect(replica).not.toHaveBeenCalled();
  });

  it("falls back to the replica only while there is no live answer", () => {
    expect(resolveLiveDoc(undefined, () => ({ id: "warm" }))).toEqual({ id: "warm" });
    expect(resolveLiveDoc(undefined, () => undefined)).toBeUndefined();
  });
});
