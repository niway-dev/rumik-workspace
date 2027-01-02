// docs/features/web-ui-and-tokens.md
import { act, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LOAD_FAILED_TITLE, lazyView } from "@/lib/lazy-view";

let error = vi.spyOn(toast, "error");
const Hello = ({ name }: { name: string }) => <p>Hello {name}</p>;
const online = (value: boolean) =>
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(value);

beforeEach(() => {
  error = vi.spyOn(toast, "error");
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("lazyView", () => {
  it("does not load until it is needed", async () => {
    const load = vi.fn(async () => Hello);
    const { View } = lazyView(load);
    const { rerender } = render(<View needed={false} name="Ada" />);
    expect(load).not.toHaveBeenCalled();
    rerender(<View needed name="Ada" />);
    expect(await screen.findByText("Hello Ada")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("renders at once after a preload", async () => {
    const { View, preload } = lazyView(async () => Hello);
    await preload();
    render(<View name="Ada" />);
    expect(screen.getByText("Hello Ada")).toBeTruthy();
  });

  it("reports a failed load, then loads on the next try", async () => {
    online(true);
    const load = vi
      .fn<() => Promise<typeof Hello>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(Hello);
    const onLoadError = vi.fn();
    const { View } = lazyView(load);
    const first = render(<View name="Ada" onLoadError={onLoadError} />);
    await act(async () => {});
    expect(onLoadError).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      LOAD_FAILED_TITLE,
      expect.objectContaining({ action: expect.objectContaining({ label: "Reload" }) }),
    );
    first.unmount();
    render(<View name="Ada" />);
    expect(await screen.findByText("Hello Ada")).toBeTruthy();
  });

  it("does not call back a view that is gone when its load fails late", async () => {
    online(true);
    let fail: (reason: Error) => void = () => {};
    const { View } = lazyView<object>(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const onLoadError = vi.fn();
    const view = render(<View onLoadError={onLoadError} />);
    view.unmount();
    await act(async () => {
      fail(new Error("offline"));
    });
    expect(onLoadError).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("offers no reload while offline", async () => {
    online(false);
    const { View } = lazyView<object>(() => Promise.reject(new Error("offline")));
    render(<View />);
    await act(async () => {});
    expect(error).toHaveBeenCalledWith(
      LOAD_FAILED_TITLE,
      expect.objectContaining({ action: undefined }),
    );
  });
});
