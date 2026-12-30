import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { bootstrap } from "../bootstrap";

vi.mock("../../api/tauri-desktop-api", () => ({ createTauriDesktopApi: () => window.api }));
vi.mock("../../lib/server-registry", () => ({ createServerRegistry: () => ({}) }));
vi.mock("../../lib/server-runtime", () => ({ createServerRuntimeManager: () => ({}) }));
// No workspace is open, so the provider never renders the app.
vi.mock("../../features/servers/server-session-provider", () => ({
  ServerSessionProvider: () => <p>pre-session</p>,
}));
vi.mock("../../features/updates/app-toasts", () => ({ AppToasts: () => <p>toasts</p> }));

const root = document.createElement("div");
root.id = "root";

beforeEach(() => {
  installFakeApi();
  document.body.append(root);
});

afterEach(() => root.remove());

it("hosts the toasts before any workspace opens", async () => {
  await act(() => bootstrap());

  expect(screen.getByText("pre-session")).toBeInTheDocument();
  expect(screen.getByText("toasts")).toBeInTheDocument();
});
