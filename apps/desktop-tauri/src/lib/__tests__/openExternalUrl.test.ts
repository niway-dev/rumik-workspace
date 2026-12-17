import { afterEach, describe, expect, it, vi } from "vitest";

const bindings = vi.hoisted(() => ({ openExternalUrl: vi.fn() }));

vi.mock("@/bindings", () => ({ commands: { openExternalUrl: bindings.openExternalUrl } }));

import { openExternalUrl } from "../open-external-url";

const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  bindings.openExternalUrl.mockReset();
});

describe("openExternalUrl", () => {
  it("copies the address and logs the refusal when the app refuses to open it", async () => {
    bindings.openExternalUrl.mockRejectedValueOnce(new Error("refused"));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    openExternalUrl("http://rumik.example/agents");
    await settled();

    expect(writeText).toHaveBeenCalledWith("http://rumik.example/agents");
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("http://rumik.example/agents"),
      expect.any(Error),
    );
    vi.unstubAllGlobals();
  });

  it("stays silent when the app opens the address", async () => {
    bindings.openExternalUrl.mockResolvedValueOnce(null);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    openExternalUrl("https://rumik.example/agents");
    await settled();

    expect(bindings.openExternalUrl).toHaveBeenCalledWith("https://rumik.example/agents");
    expect(log).not.toHaveBeenCalled();
  });
});
