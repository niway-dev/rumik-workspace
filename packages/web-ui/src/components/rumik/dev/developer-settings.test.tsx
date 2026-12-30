import type { FeatureFlagDefinition } from "@rumik/domain/flags";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEATURE_FLAG_STORAGE_KEY, FeatureFlagsProvider } from "../../../lib/dev/feature-flags";
import { DeveloperSettingsView } from "./developer-settings";

const FLAGS: readonly FeatureFlagDefinition[] = [
  { id: "alpha", label: "Alpha", description: "First flag" },
  { id: "beta", label: "Beta", description: "Second flag" },
];

const renderView = (
  flags: readonly FeatureFlagDefinition[] = FLAGS,
  onReplayOnboarding = vi.fn(),
) => {
  render(
    <FeatureFlagsProvider enabled flags={flags}>
      <DeveloperSettingsView onReplayOnboarding={onReplayOnboarding} />
    </FeatureFlagsProvider>,
  );
  return { onReplayOnboarding };
};

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("DeveloperSettingsView", () => {
  it("renders a switch per injected flag and toggles it", () => {
    renderView();
    expect(screen.getByRole("heading", { name: "Feature flags" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Onboarding" })).toBeInTheDocument();
    expect(screen.getByText("First flag")).toBeInTheDocument();
    expect(screen.getByText("Second flag")).toBeInTheDocument();
    expect(document.querySelector('[data-setting-id="developer-flags"]')).not.toBeNull();
    expect(document.querySelector('[data-setting-id="developer-onboarding"]')).not.toBeNull();

    const alpha = screen.getByRole("switch", { name: "Alpha" });
    const beta = screen.getByRole("switch", { name: "Beta" });
    expect(alpha).not.toBeChecked();
    expect(beta).not.toBeChecked();

    fireEvent.click(alpha);
    expect(alpha).toBeChecked();
    expect(beta).not.toBeChecked();
    expect(localStorage.getItem(FEATURE_FLAG_STORAGE_KEY)).toBe(JSON.stringify({ alpha: true }));

    fireEvent.click(beta);
    expect(beta).toBeChecked();
    expect(localStorage.getItem(FEATURE_FLAG_STORAGE_KEY)).toBe(
      JSON.stringify({ alpha: true, beta: true }),
    );
  });

  it("says where flags are declared when none exist", () => {
    renderView([]);
    expect(screen.getByText(/packages\/domain\/src\/flags\/index\.ts/)).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("replays onboarding from the Onboarding row and accepts overrides", () => {
    const onReplayOnboarding = vi.fn();
    render(
      <FeatureFlagsProvider enabled flags={[]}>
        <DeveloperSettingsView
          copy={{ replayButton: "Repetir onboarding" }}
          onReplayOnboarding={onReplayOnboarding}
        />
      </FeatureFlagsProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Repetir onboarding" }));
    expect(onReplayOnboarding).toHaveBeenCalledOnce();
  });
});
