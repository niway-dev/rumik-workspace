import { afterEach, describe, expect, it, vi } from "vitest";

const bindings = vi.hoisted(() => ({ openExternalUrl: vi.fn() }));

vi.mock("@/bindings", () => ({ commands: { openExternalUrl: bindings.openExternalUrl } }));

import { openExternalUrl } from "../open-external-url";

const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  bindings.openExternalUrl.mockReset();
});

describe("openExternalUrl", () => {
  it("shows the address when the app refuses to open it", async () => {
    bindings.openExternalUrl.mockRejectedValueOnce(new Error("refused"));
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});

    openExternalUrl("http://rumik.example/agents");
    await settled();

    expect(alert).toHaveBeenCalledWith(expect.stringContaining("http://rumik.example/agents"));
  });

  it("stays silent when the app opens the address", async () => {
    bindings.openExternalUrl.mockResolvedValueOnce(null);
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});

    openExternalUrl("https://rumik.example/agents");
    await settled();

    expect(bindings.openExternalUrl).toHaveBeenCalledWith("https://rumik.example/agents");
    expect(alert).not.toHaveBeenCalled();
  });
});
