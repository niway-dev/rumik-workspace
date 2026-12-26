import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ProviderConfig, ProviderView } from "@/bindings";
import { AI_PROVIDERS_CHANGED } from "@/features/notes/ai/note-ai-runner-choice";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { AiProvidersCard, type AiProvidersSettingsApi } from "./ai-providers-card";

const view = (over: Partial<ProviderView> = {}): ProviderView => ({
  id: "anthropic-1",
  kind: "anthropic",
  label: "My Claude",
  baseUrl: "https://api.anthropic.com",
  model: "claude-x",
  hasKey: false,
  host: "api.anthropic.com",
  local: false,
  ...over,
});

function fakeApi(initial: ProviderView[] = []) {
  let rows = initial;
  const api = {
    list: vi.fn(async () => rows),
    save: vi.fn(async (config: ProviderConfig) => {
      const next = view({ ...config, hasKey: false, host: "api.anthropic.com" });
      rows = [...rows, next];
      return next;
    }),
    remove: vi.fn(async (id: string) => {
      rows = rows.filter((row) => row.id !== id);
    }),
    setKey: vi.fn(async (id: string, _key: string) => {
      rows = rows.map((row) => (row.id === id ? { ...row, hasKey: true } : row));
      return rows.find((row) => row.id === id) as ProviderView;
    }),
    clearKey: vi.fn(async (id: string) => {
      rows = rows.map((row) => (row.id === id ? { ...row, hasKey: false } : row));
      return rows.find((row) => row.id === id) as ProviderView;
    }),
  } satisfies AiProvidersSettingsApi;
  return api;
}

describe("AiProvidersCard", () => {
  it("adds a provider with its key, empties the key field and tells the panel", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const api = fakeApi();
    const changed = vi.fn();
    window.addEventListener(AI_PROVIDERS_CHANGED, changed);
    renderWithProviders(<AiProvidersCard api={api} />);

    await user.click(screen.getByRole("button", { name: "Add provider" }));
    await user.type(screen.getByLabelText("Name"), "My Claude");
    await user.type(screen.getByLabelText("Model"), "claude-x");
    const keyField = screen.getByLabelText("API key") as HTMLInputElement;
    expect(keyField.type).toBe("password");
    await user.type(keyField, "sk-secret-123");
    await user.click(screen.getByRole("button", { name: "Add provider" }));

    await waitFor(() => expect(api.setKey).toHaveBeenCalled());
    expect(api.save.mock.calls[0]?.[0]).toMatchObject({
      kind: "anthropic",
      label: "My Claude",
      model: "claude-x",
      baseUrl: "",
    });
    expect(api.save.mock.calls[0]?.[0].id).toMatch(/^anthropic-[0-9a-f]{8}$/);
    expect(api.setKey.mock.calls[0]?.[1]).toBe("sk-secret-123");
    expect(await screen.findByText("A key is stored.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("sk-secret-123");
    expect(screen.queryByLabelText("API key")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add provider" }));
    expect((screen.getByLabelText("API key") as HTMLInputElement).value).toBe("");
    expect(changed).toHaveBeenCalled();
    window.removeEventListener(AI_PROVIDERS_CHANGED, changed);
  });

  it("saves, then removes, the key of an existing provider; the field is emptied at once", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const api = fakeApi([view()]);
    renderWithProviders(<AiProvidersCard api={api} />);
    expect(await screen.findByText(/No key stored/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save key" })).toBeDisabled();

    const field = screen.getByLabelText("API key for My Claude") as HTMLInputElement;
    await user.type(field, "sk-live");
    await user.click(screen.getByRole("button", { name: "Save key" }));
    expect(field.value).toBe("");
    expect(api.setKey).toHaveBeenCalledWith("anthropic-1", "sk-live");
    expect(await screen.findByText("A key is stored.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("sk-live");
    expect(screen.queryByLabelText("API key for My Claude")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Replace key" }));
    expect(screen.getByLabelText("API key for My Claude")).toHaveValue("");

    await user.click(screen.getByRole("button", { name: "Remove key" }));
    expect(api.clearKey).toHaveBeenCalledWith("anthropic-1");
    expect(await screen.findByText(/No key stored/)).toBeTruthy();
  });

  it("shows an Ollama provider as local and asks for no key", async () => {
    installFakeApi();
    const api = fakeApi([
      view({
        id: "ollama-1",
        kind: "ollama",
        label: "Local",
        host: "127.0.0.1:11434",
        local: true,
      }),
    ]);
    renderWithProviders(<AiProvidersCard api={api} />);
    expect(await screen.findByText(/Stays on this computer \(127\.0\.0\.1:11434\)/)).toBeTruthy();
    expect(screen.queryByLabelText("API key for Local")).toBeNull();
  });

  it("removes a provider and shows the refusal of the Rust core", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const api = fakeApi([view()]);
    renderWithProviders(<AiProvidersCard api={api} />);
    await user.click(await screen.findByRole("button", { name: "Remove provider" }));
    await waitFor(() => expect(screen.queryByText("My Claude")).toBeNull());

    api.save.mockRejectedValueOnce("The address must use https.");
    await user.click(screen.getByRole("button", { name: "Add provider" }));
    await user.type(screen.getByLabelText("Name"), "X");
    await user.type(screen.getByLabelText("Model"), "m");
    await user.click(screen.getByRole("button", { name: "Add provider" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The address must use https.");
  });

  it("forgets the typed key on Cancel", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const api = fakeApi();
    renderWithProviders(<AiProvidersCard api={api} />);

    await user.click(screen.getByRole("button", { name: "Add provider" }));
    await user.type(screen.getByLabelText("Name"), "My Claude");
    await user.type(screen.getByLabelText("API key"), "sk-secret-123");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Add provider" }));

    expect(screen.getByLabelText("API key")).toHaveValue("");
    expect(screen.getByLabelText("Name")).toHaveValue("");
    expect(api.save).not.toHaveBeenCalled();
  });
});
