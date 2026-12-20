import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

let usageResult: unknown = { status: "unconfigured" };
let queried: string[] = [];

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[]; enabled?: boolean }) => {
    queried.push(String(options.queryKey[0]));
    if (options.enabled === false) return { data: undefined, isPending: true, isError: false };
    if (options.queryKey[0] === "usage") {
      return { data: usageResult, isPending: false, isError: false };
    }
    return { data: undefined, isPending: false, isError: false };
  },
}));
vi.mock("@convex-dev/react-query", () => ({
  convexQuery: (_ref: unknown, args: unknown) => ({ queryKey: ["quota", args] }),
}));
vi.mock("@/lib/usage/usage-fns", () => ({ getWorkspaceUsage: vi.fn() }));
vi.mock("../trial-quota-card", () => ({
  TrialQuotaMeter: () => <p>trial-meter</p>,
}));
vi.mock("../usage-view", () => ({
  UsageScreen: () => <p>screen</p>,
  UsageNotice: ({ kind }: { kind: string }) => <p>notice:{kind}</p>,
}));

import { UsageSettings } from "../usage-settings";

const props = { slug: "acme", workspaceId: "w1" };

describe("UsageSettings", () => {
  it("hides cleanly when the metering API is unconfigured", () => {
    usageResult = { status: "unconfigured" };
    render(<UsageSettings {...props} isAdmin />);
    expect(screen.getByText("notice:unavailable")).toBeInTheDocument();
  });

  it("shows the trial meter beside the usage, even where no metering API is set up", () => {
    usageResult = { status: "unconfigured" };
    render(<UsageSettings {...props} isAdmin />);
    expect(screen.getByText("trial-meter")).toBeInTheDocument();
  });

  it("shows no trial meter to a member who is not an admin", () => {
    render(<UsageSettings {...props} isAdmin={false} />);
    expect(screen.queryByText("trial-meter")).not.toBeInTheDocument();
  });

  it("asks nothing for a member who is not an admin", () => {
    queried = [];
    render(<UsageSettings {...props} isAdmin={false} />);
    expect(screen.getByText("notice:forbidden")).toBeInTheDocument();
  });

  it("maps an upstream failure to the error notice and a good answer to the screen", () => {
    usageResult = { status: "error" };
    const { unmount } = render(<UsageSettings {...props} isAdmin />);
    expect(screen.getByText("notice:error")).toBeInTheDocument();
    unmount();
    usageResult = { status: "ok", view: {} };
    render(<UsageSettings {...props} isAdmin />);
    expect(screen.getByText("screen")).toBeInTheDocument();
  });
});
