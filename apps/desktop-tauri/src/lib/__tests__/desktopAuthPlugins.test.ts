import { describe, expect, it } from "vitest";
import { desktopAuthPlugins } from "../auth-client";

describe("desktop auth client plugins", () => {
  it("keeps the two-step plugin ahead of the cross-domain cookie store", () => {
    const storage = { getItem: () => null, setItem: () => {} };
    expect(desktopAuthPlugins(storage, "rumik").map((plugin) => plugin.id)).toEqual([
      "convex",
      "two-factor",
      "cross-domain",
    ]);
  });
});
