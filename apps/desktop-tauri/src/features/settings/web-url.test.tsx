import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  renderShell,
  row,
  seedStore,
  testServersApi,
  WORKSPACE_ID,
} from "@/features/issues/__tests__/harness";

describe("Settings in a build with no web app address", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("shows the web pages as out of reach instead of failing", async () => {
    vi.stubEnv("VITE_WEB_URL", undefined);
    const store = await seedStore({
      scopes: ["ws", "user:m1"],
      rows: [
        row("workspaces", WORKSPACE_ID, "ws", { name: "Acme", slug: "acme" }),
        row("members", "m1", "ws", { displayName: "Ada", status: "active", role: "owner" }),
      ],
    });
    // No profile for the active server: the address would come from the build.
    await renderShell({
      store,
      servers: { ...testServersApi(), profiles: [] },
      landing: { location: { kind: "settings", page: "integrations" } },
    });

    expect(await screen.findByText(/This server has no web app/)).toBeInTheDocument();
    for (const button of screen.getAllByRole("button", { name: /^Open .+ on the web$/ })) {
      expect(button).toBeDisabled();
    }
  });
});
