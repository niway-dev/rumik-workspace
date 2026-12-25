import { act, render, screen } from "@testing-library/react";
import { PreferencesForm } from "@rumik/web-ui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useReading, writeReading } from "./reading-store";

function Probe() {
  const { size, font } = useReading();
  return <output>{`${size} ${font}`}</output>;
}

describe("reading store", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("keeps each choice beside the other one", () => {
    render(<Probe />);
    act(() => writeReading({ size: "large" }));
    act(() => writeReading({ font: "serif" }));
    expect(screen.getByRole("status")).toHaveTextContent("large serif");
  });

  /**
   * The desktop writes where web-ui reads. If web-ui moves its key or stops listening to the
   * `storage` event, the editors would keep the old size: this fails first.
   */
  it("is the value web-ui's own reading controls show", () => {
    const nothing = async () => {};
    render(
      <PreferencesForm
        ready={false}
        timezone={undefined}
        weekStartsOn={undefined}
        workspaceTimezone={null}
        effectiveZone="UTC"
        deviceZone="UTC"
        zoneNotice={null}
        autoStart={false}
        onTimezoneChange={nothing}
        onWeekStartChange={nothing}
        onAutoStartChange={() => {}}
      />,
    );
    act(() => writeReading({ size: "large" }));
    expect(screen.getByRole("button", { name: "Text size: Large" })).toBeInTheDocument();
  });

  it("keeps a choice storage refuses until a newer one is stored", () => {
    render(<Probe />);
    const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    act(() => writeReading({ size: "large" }));
    act(() => writeReading({ font: "serif" }));
    expect(screen.getByRole("status")).toHaveTextContent("large serif");
    refuse.mockRestore();

    // Another window stored its own choice.
    window.localStorage.setItem("rumik.reading", JSON.stringify({ size: "small", font: "sans" }));
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "rumik.reading" }));
    });
    expect(screen.getByRole("status")).toHaveTextContent("small sans");
  });
});
