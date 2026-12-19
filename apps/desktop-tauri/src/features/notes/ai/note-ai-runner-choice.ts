import type { ProviderView } from "@/bindings";

/** The value of the "Run with" selector that means the sandboxed local CLI. */
export const CLI_RUNNER = "cli";

/** Settings dispatches this on `window` after it saves or removes a provider or a key. */
export const AI_PROVIDERS_CHANGED = "rumik:ai-providers-changed";

const STORAGE_KEY = "rumik.noteAi.runner";

/** The runner the member picked last, or the CLI. It holds a provider id, never a key. */
export function readStoredRunner(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? CLI_RUNNER;
  } catch {
    return CLI_RUNNER;
  }
}

export function storeRunner(runner: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, runner);
  } catch {
    // Storage can be unavailable; the choice then lasts until the panel unmounts.
  }
}

/**
 * Providers a request can run with: a stored key, or Ollama on this machine, which needs none.
 * A provider without a key is not offered, so a request never fails only for a missing key.
 */
export function runnableProviders(providers: readonly ProviderView[]): ProviderView[] {
  return providers.filter((provider) => provider.hasKey || provider.kind === "ollama");
}
