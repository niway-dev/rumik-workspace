import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

import { useOpenIssueDoc } from "./use-docs-navigate";

afterEach(() => {
  vi.restoreAllMocks();
  navigate.mockReset();
});

describe("useOpenIssueDoc", () => {
  it("opens a document in the app, in its team or the workspace docs", () => {
    const { result } = renderHook(() => useOpenIssueDoc("acme"));
    act(() => result.current({ docId: "d1", teamKey: "WEB" }, { newTab: false }));
    expect(navigate).toHaveBeenLastCalledWith({
      to: "/w/$slug/team/$teamKey/docs",
      params: { slug: "acme", teamKey: "WEB" },
      search: { doc: "d1", tab: "editor" },
    });
    act(() => result.current({ docId: "d2" }, { newTab: false }));
    expect(navigate).toHaveBeenLastCalledWith({
      to: "/w/$slug/docs",
      params: { slug: "acme" },
      search: { doc: "d2", tab: "editor" },
    });
  });

  it("opens a new browser tab with its encoded docs URL", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const { result } = renderHook(() => useOpenIssueDoc("acme"));
    act(() => result.current({ docId: "d/1", teamKey: "WEB" }, { newTab: true }));
    expect(open).toHaveBeenCalledWith(
      "/w/acme/team/WEB/docs?doc=d%2F1&tab=editor",
      "_blank",
      "noopener,noreferrer",
    );
    expect(navigate).not.toHaveBeenCalled();
  });
});
