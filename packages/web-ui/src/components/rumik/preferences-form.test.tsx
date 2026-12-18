import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { READING_STORAGE_KEY, resetReadingPreferencesCache } from "../../lib/reading-preferences";
import { PreferencesForm, type PreferencesFormProps } from "./preferences-form";

const base = (over: Partial<PreferencesFormProps> = {}): PreferencesFormProps => ({
  ready: true,
  timezone: "America/Lima",
  weekStartsOn: undefined,
  workspaceTimezone: "Europe/Madrid",
  effectiveZone: "America/Lima",
  deviceZone: "Asia/Tokyo",
  zoneNotice: null,
  autoStart: false,
  onTimezoneChange: vi.fn().mockResolvedValue(undefined),
  onWeekStartChange: vi.fn().mockResolvedValue(undefined),
  onAutoStartChange: vi.fn(),
  ...over,
});

describe("PreferencesForm (AC26)", () => {
  it("shows the syncing notice until the scopes are ready", () => {
    render(<PreferencesForm {...base({ ready: false })} />);
    expect(screen.getByRole("status")).toHaveTextContent("Syncing your workspace");
    expect(screen.queryByLabelText("Time zone")).toBeNull();
  });

  it("saves a valid IANA zone", async () => {
    const props = base();
    render(<PreferencesForm {...props} />);
    const input = screen.getByLabelText("Time zone");
    expect(input).toHaveValue("America/Lima");
    fireEvent.change(input, { target: { value: "Asia/Tokyo" } });
    fireEvent.click(screen.getByRole("button", { name: "Save zone" }));
    await waitFor(() => expect(props.onTimezoneChange).toHaveBeenCalledWith("Asia/Tokyo"));
  });

  it("refuses a name that is not a time zone and sends nothing", () => {
    const props = base();
    render(<PreferencesForm {...props} />);
    fireEvent.change(screen.getByLabelText("Time zone"), { target: { value: "Mars/Olympus" } });
    fireEvent.click(screen.getByRole("button", { name: "Save zone" }));
    expect(screen.getByRole("alert")).toHaveTextContent("not a time zone");
    expect(props.onTimezoneChange).not.toHaveBeenCalled();
  });

  it("uses this device's zone, and returns to the workspace's zone", async () => {
    const props = base();
    render(<PreferencesForm {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Use this device's zone" }));
    await waitFor(() => expect(props.onTimezoneChange).toHaveBeenLastCalledWith("Asia/Tokyo"));
    fireEvent.click(screen.getByRole("button", { name: "Use the workspace's zone" }));
    await waitFor(() => expect(props.onTimezoneChange).toHaveBeenLastCalledWith(null));
  });

  it("reports a rejected write", async () => {
    const props = base({ onTimezoneChange: vi.fn().mockRejectedValue(new Error("offline")) });
    render(<PreferencesForm {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Use this device's zone" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
  });

  it("explains which zone is in use and shows the unknown-zone notice", () => {
    render(
      <PreferencesForm
        {...base({
          timezone: undefined,
          effectiveZone: "Europe/Madrid",
          zoneNotice: "Saved zone is unknown.",
        })}
      />,
    );
    expect(screen.getByText(/use Europe\/Madrid \(the workspace/)).toBeInTheDocument();
    expect(screen.getByText("Saved zone is unknown.")).toBeInTheDocument();
  });

  it("sets the week start and returns to the Monday default", () => {
    const props = base({ weekStartsOn: 7 });
    render(<PreferencesForm {...props} />);
    const select = screen.getByLabelText("Week starts on");
    expect(select).toHaveValue("7");
    fireEvent.change(select, { target: { value: "3" } });
    expect(props.onWeekStartChange).toHaveBeenLastCalledWith(3);
    fireEvent.change(select, { target: { value: "" } });
    expect(props.onWeekStartChange).toHaveBeenLastCalledWith(null);
  });

  it("toggles the branch-copy preference", () => {
    const props = base();
    render(<PreferencesForm {...props} />);
    fireEvent.click(screen.getByLabelText(/Start the issue when I copy its branch name/));
    expect(props.onAutoStartChange).toHaveBeenCalledWith(true);
  });
});

describe("PreferencesForm, Reading", () => {
  afterEach(() => {
    localStorage.clear();
    resetReadingPreferencesCache();
  });

  const pick = async (trigger: RegExp, option: string) => {
    fireEvent.click(screen.getByRole("button", { name: trigger }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: option }));
  };

  it("stores the size and the font on this device, with no synced write", async () => {
    const props = base();
    render(<PreferencesForm {...props} />);
    await pick(/Text size/, "Large");
    await pick(/Reading font/, "Serif");
    expect(JSON.parse(localStorage.getItem(READING_STORAGE_KEY) ?? "null")).toEqual({
      size: "large",
      font: "serif",
    });
    expect(screen.getByRole("button", { name: "Text size: Large" })).toBeInTheDocument();
    expect(props.onTimezoneChange).not.toHaveBeenCalled();
    expect(props.onWeekStartChange).not.toHaveBeenCalled();
  });

  it("is available while the workspace is still syncing", () => {
    render(<PreferencesForm {...base({ ready: false })} />);
    expect(screen.getByRole("button", { name: /Text size/ })).toBeInTheDocument();
  });
});
