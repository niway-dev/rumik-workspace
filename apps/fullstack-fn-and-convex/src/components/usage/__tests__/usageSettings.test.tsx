import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

let usageResult: unknown = { status: "unconfigured" };
let storageResult: { bytes: number; files: number; store: "convex" | "r2" | null } | undefined;
let queried: { key: string; enabled: boolean | undefined }[] = [];

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[]; enabled?: boolean }) => {
    const key = String(options.queryKey[0]);
    queried.push({ key, enabled: options.enabled });
    if (options.enabled === false) return { data: undefined, isPending: true, isError: false };
    if (key === "usage") {
      return { data: usageResult, isPending: false, isError: false };
    }
    if (key === "storage") {
      return { data: storageResult, isPending: false, isError: false };
    }
    return { data: undefined, isPending: false, isError: false };
  },
}));
vi.mock("@rumik/convex-api/convex/_generated/api", () => ({
  api: {
    workspaceQuotas: {
      getWorkspaceQuota: "quota",
      getWorkspaceStorageUsage: "storage",
    },
  },
}));
vi.mock("@convex-dev/react-query", () => ({
  convexQuery: (ref: unknown, args: unknown) => ({ queryKey: [String(ref), args] }),
}));
vi.mock("@/lib/usage/usage-fns", () => ({ getWorkspaceUsage: vi.fn() }));
vi.mock("../trial-quota-card", () => ({
  TrialQuotaMeter: () => <p>trial-meter</p>,
}));
vi.mock("../usage-view", () => ({
  UsageScreen: ({
    storage,
  }: {
    storage?: { bytes: number; files: number; store: "convex" | "r2" | null };
  }) => <p>screen:{storage ? `${storage.bytes}/${storage.files}/${storage.store}` : "none"}</p>,
  AttachmentStorageSection: ({
    storage,
  }: {
    storage: { bytes: number; files: number; store: "convex" | "r2" | null };
  }) => (
    <p>
      storage:{storage.bytes}/{storage.files}/{storage.store}
    </p>
  ),
  UsageNotice: ({ kind }: { kind: string }) => <p>notice:{kind}</p>,
}));

import { UsageSettings } from "../usage-settings";

const props = { slug: "acme", workspaceId: "w1" };

describe("UsageSettings", () => {
  it("hides cleanly when the metering API is unconfigured", () => {
    usageResult = { status: "unconfigured" };
    storageResult = undefined;
    render(<UsageSettings {...props} isAdmin />);
    expect(screen.getByText("notice:unavailable")).toBeInTheDocument();
    expect(screen.queryByText(/^storage:/)).not.toBeInTheDocument();
  });

  it("shows attachment storage alongside the unconfigured notice when storage data is available", () => {
    usageResult = { status: "unconfigured" };
    storageResult = { bytes: 2_000_000_000, files: 12, store: "convex" };
    render(<UsageSettings {...props} isAdmin />);
    expect(screen.getByText("notice:unavailable")).toBeInTheDocument();
    expect(screen.getByText("storage:2000000000/12/convex")).toBeInTheDocument();
  });

  it("shows the trial meter beside the usage, even where no metering API is set up", () => {
    usageResult = { status: "unconfigured" };
    storageResult = undefined;
    render(<UsageSettings {...props} isAdmin />);
    expect(screen.getByText("trial-meter")).toBeInTheDocument();
  });

  it("shows no trial meter or storage to a member who is not an admin", () => {
    storageResult = { bytes: 2_000_000_000, files: 12, store: "convex" };
    render(<UsageSettings {...props} isAdmin={false} />);
    expect(screen.queryByText("trial-meter")).not.toBeInTheDocument();
    expect(screen.queryByText(/^storage:/)).not.toBeInTheDocument();
  });

  it("asks nothing for a member who is not an admin", () => {
    queried = [];
    render(<UsageSettings {...props} isAdmin={false} />);
    expect(screen.getByText("notice:forbidden")).toBeInTheDocument();
    expect(queried.every((entry) => entry.enabled === false)).toBe(true);
  });

  it("maps an upstream failure to the error notice and passes storage to the screen when ok", () => {
    usageResult = { status: "error" };
    storageResult = { bytes: 500_000, files: 3, store: "r2" };
    const { unmount } = render(<UsageSettings {...props} isAdmin />);
    expect(screen.getByText("notice:error")).toBeInTheDocument();
    unmount();
    usageResult = { status: "ok", view: {} };
    render(<UsageSettings {...props} isAdmin />);
    expect(screen.getByText("screen:500000/3/r2")).toBeInTheDocument();
  });
});
