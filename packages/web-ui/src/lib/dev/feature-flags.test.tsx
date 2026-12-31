import type { FeatureFlagDefinition, FeatureFlagId } from "@rumik/domain/flags";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FEATURE_FLAG_STORAGE_KEY,
  FeatureFlagsProvider,
  useFeatureFlag,
  useFeatureFlagSwitches,
} from "./feature-flags";

const FLAGS: readonly FeatureFlagDefinition[] = [
  { id: "alpha", label: "Alpha", description: "First flag" },
  { id: "beta", label: "Beta", description: "Second flag" },
];

function Probe({ id = "alpha" }: { id?: string }) {
  const on = useFeatureFlag(id as FeatureFlagId);
  const { flags, setFlag } = useFeatureFlagSwitches();
  return (
    <>
      <output data-testid="value">{on ? "on" : "off"}</output>
      <output data-testid="values">
        {flags.map((flag) => `${flag.id}:${flag.value ? "on" : "off"}`).join(",")}
      </output>
      <button type="button" onClick={() => setFlag("alpha", true)}>
        enable alpha
      </button>
      <button type="button" onClick={() => setFlag("alpha", false)}>
        disable alpha
      </button>
      <button type="button" onClick={() => setFlag("ghost", true)}>
        enable ghost
      </button>
    </>
  );
}

const stored = () => localStorage.getItem(FEATURE_FLAG_STORAGE_KEY);

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("the feature flag store", () => {
  it("is off by default for every declared flag", () => {
    render(
      <FeatureFlagsProvider enabled flags={FLAGS}>
        <Probe />
      </FeatureFlagsProvider>,
    );
    expect(screen.getByTestId("value")).toHaveTextContent("off");
    expect(screen.getByTestId("values")).toHaveTextContent("alpha:off,beta:off");
    expect(stored()).toBeNull();
  });

  it("is off without a provider and reads no storage", () => {
    localStorage.setItem(FEATURE_FLAG_STORAGE_KEY, JSON.stringify({ alpha: true }));
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    render(<Probe />);
    expect(screen.getByTestId("value")).toHaveTextContent("off");
    expect(screen.getByTestId("values")).not.toHaveTextContent("on");
    expect(getItem).not.toHaveBeenCalled();
  });

  it("is off when disabled even with a stored value, and reads no storage", () => {
    localStorage.setItem(FEATURE_FLAG_STORAGE_KEY, JSON.stringify({ alpha: true }));
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    render(
      <FeatureFlagsProvider enabled={false} flags={FLAGS}>
        <Probe />
      </FeatureFlagsProvider>,
    );
    expect(screen.getByTestId("value")).toHaveTextContent("off");
    expect(screen.getByTestId("values")).toHaveTextContent("alpha:off,beta:off");
    expect(getItem).not.toHaveBeenCalled();
  });

  it("toggles a flag and persists it under the one key", () => {
    render(
      <FeatureFlagsProvider enabled flags={FLAGS}>
        <Probe />
      </FeatureFlagsProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "enable alpha" }));
    expect(screen.getByTestId("value")).toHaveTextContent("on");
    expect(screen.getByTestId("values")).toHaveTextContent("alpha:on,beta:off");
    expect(stored()).toBe(JSON.stringify({ alpha: true }));

    fireEvent.click(screen.getByRole("button", { name: "disable alpha" }));
    expect(screen.getByTestId("value")).toHaveTextContent("off");
    expect(stored()).toBe(JSON.stringify({}));
  });

  it("ignores unknown ids in storage and in the setter", () => {
    localStorage.setItem(
      FEATURE_FLAG_STORAGE_KEY,
      JSON.stringify({ alpha: true, ghost: true, beta: false }),
    );
    render(
      <FeatureFlagsProvider enabled flags={FLAGS}>
        <Probe />
      </FeatureFlagsProvider>,
    );
    expect(screen.getByTestId("value")).toHaveTextContent("on");
    expect(screen.getByTestId("values")).toHaveTextContent("alpha:on,beta:off");

    fireEvent.click(screen.getByRole("button", { name: "enable ghost" }));
    expect(screen.getByTestId("values")).toHaveTextContent("alpha:on,beta:off");

    fireEvent.click(screen.getByRole("button", { name: "disable alpha" }));
    expect(stored()).toBe(JSON.stringify({}));
  });

  it("ignores bad JSON and non-object values", () => {
    localStorage.setItem(FEATURE_FLAG_STORAGE_KEY, "not json");
    render(
      <FeatureFlagsProvider enabled flags={FLAGS}>
        <Probe />
      </FeatureFlagsProvider>,
    );
    expect(screen.getByTestId("value")).toHaveTextContent("off");

    localStorage.setItem(FEATURE_FLAG_STORAGE_KEY, "[]");
    render(
      <FeatureFlagsProvider enabled flags={FLAGS}>
        <Probe />
      </FeatureFlagsProvider>,
    );
    expect(screen.getAllByTestId("value")[1]).toHaveTextContent("off");
  });

  it("works for the session when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(
      <FeatureFlagsProvider enabled flags={FLAGS}>
        <Probe />
      </FeatureFlagsProvider>,
    );
    expect(screen.getByTestId("value")).toHaveTextContent("off");
    fireEvent.click(screen.getByRole("button", { name: "enable alpha" }));
    expect(screen.getByTestId("value")).toHaveTextContent("on");
    expect(screen.getByTestId("values")).toHaveTextContent("alpha:on,beta:off");
  });

  it("follows another window through the storage event", () => {
    render(
      <FeatureFlagsProvider enabled flags={FLAGS}>
        <Probe id="beta" />
      </FeatureFlagsProvider>,
    );
    expect(screen.getByTestId("value")).toHaveTextContent("off");

    localStorage.setItem(FEATURE_FLAG_STORAGE_KEY, JSON.stringify({ beta: true }));
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: FEATURE_FLAG_STORAGE_KEY }));
    });
    expect(screen.getByTestId("value")).toHaveTextContent("on");

    localStorage.setItem(FEATURE_FLAG_STORAGE_KEY, JSON.stringify({ alpha: true }));
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: FEATURE_FLAG_STORAGE_KEY }));
    });
    expect(screen.getByTestId("value")).toHaveTextContent("off");
  });
});
