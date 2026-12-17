import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_READING_PREFERENCES,
  READING_STORAGE_KEY,
  getReadingPreferences,
  resetReadingPreferencesCache,
  setReadingFont,
  setReadingSize,
  useReadingPreferences,
} from "./reading-preferences";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  resetReadingPreferencesCache();
});

describe("reading preferences", () => {
  it("defaults to the default size and the sans font", () => {
    expect(getReadingPreferences()).toEqual({ size: "default", font: "sans" });
    expect(DEFAULT_READING_PREFERENCES).toEqual({ size: "default", font: "sans" });
  });

  it("stores each choice on this device and keeps the other one", () => {
    setReadingSize("large");
    setReadingFont("serif");
    expect(JSON.parse(localStorage.getItem(READING_STORAGE_KEY) ?? "null")).toEqual({
      size: "large",
      font: "serif",
    });
    resetReadingPreferencesCache();
    expect(getReadingPreferences()).toEqual({ size: "large", font: "serif" });
  });

  it("falls back per field when the stored value is wrong or not JSON", () => {
    localStorage.setItem(READING_STORAGE_KEY, JSON.stringify({ size: "huge", font: "serif" }));
    expect(getReadingPreferences()).toEqual({ size: "default", font: "serif" });
    resetReadingPreferencesCache();
    localStorage.setItem(READING_STORAGE_KEY, "{not json");
    expect(getReadingPreferences()).toEqual(DEFAULT_READING_PREFERENCES);
  });

  it("updates a mounted reader at once, and on a change from another window", () => {
    function Probe() {
      const { size, font } = useReadingPreferences();
      return <p data-testid="probe">{`${size}/${font}`}</p>;
    }
    render(<Probe />);
    expect(screen.getByTestId("probe")).toHaveTextContent("default/sans");
    act(() => setReadingSize("small"));
    expect(screen.getByTestId("probe")).toHaveTextContent("small/sans");
    act(() => {
      localStorage.setItem(READING_STORAGE_KEY, JSON.stringify({ size: "large", font: "serif" }));
      window.dispatchEvent(new StorageEvent("storage", { key: READING_STORAGE_KEY }));
    });
    expect(screen.getByTestId("probe")).toHaveTextContent("large/serif");
  });

  it("rereads storage after the last reader unmounts, and keeps another window's field on write", () => {
    function Probe() {
      const { size, font } = useReadingPreferences();
      return <p data-testid="probe">{`${size}/${font}`}</p>;
    }
    const first = render(<Probe />);
    expect(screen.getByTestId("probe")).toHaveTextContent("default/sans");
    first.unmount();
    // Another window stores a choice while nothing here listens.
    localStorage.setItem(READING_STORAGE_KEY, JSON.stringify({ size: "large", font: "sans" }));
    render(<Probe />);
    expect(screen.getByTestId("probe")).toHaveTextContent("large/sans");
    act(() => setReadingFont("serif"));
    expect(JSON.parse(localStorage.getItem(READING_STORAGE_KEY) ?? "null")).toEqual({
      size: "large",
      font: "serif",
    });
  });

  it("keeps a choice storage refused, across setters and an unmount", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    function Probe() {
      const { size, font } = useReadingPreferences();
      return <p data-testid="probe">{`${size}/${font}`}</p>;
    }
    const first = render(<Probe />);
    act(() => setReadingSize("large"));
    act(() => setReadingFont("serif"));
    expect(screen.getByTestId("probe")).toHaveTextContent("large/serif");
    first.unmount();
    render(<Probe />);
    expect(screen.getByTestId("probe")).toHaveTextContent("large/serif");
    setItem.mockRestore();
    act(() => {
      localStorage.setItem(READING_STORAGE_KEY, JSON.stringify({ size: "small", font: "sans" }));
      window.dispatchEvent(new StorageEvent("storage", { key: READING_STORAGE_KEY }));
    });
    expect(screen.getByTestId("probe")).toHaveTextContent("small/sans");
  });
});
