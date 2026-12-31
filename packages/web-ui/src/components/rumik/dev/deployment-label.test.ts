import { describe, expect, it } from "vitest";
import { deploymentLabel } from "./deployment-label";

describe("deploymentLabel", () => {
  it("names a Convex cloud deployment by its slug", () => {
    expect(deploymentLabel("https://x.convex.cloud")).toBe("x");
    expect(deploymentLabel("https://happy-otter-123.convex.cloud/")).toBe("happy-otter-123");
  });

  it("keeps the host and port of any other valid URL", () => {
    expect(deploymentLabel("http://127.0.0.1:3210")).toBe("127.0.0.1:3210");
    expect(deploymentLabel("https://example.com/some/path?q=1")).toBe("example.com");
    expect(deploymentLabel("http://localhost:8080")).toBe("localhost:8080");
  });

  it("returns null for an empty or invalid URL", () => {
    expect(deploymentLabel("")).toBeNull();
    expect(deploymentLabel("   ")).toBeNull();
    expect(deploymentLabel("not a url")).toBeNull();
    expect(deploymentLabel("https://")).toBeNull();
  });
});
