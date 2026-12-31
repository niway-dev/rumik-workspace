import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const refetch = vi.fn(() => Promise.resolve());
let queryCalls = 0;

const pageOneData = {
  page: [
    {
      at: 1_700_000_000_000,
      action: "operator.quota_overridden" as const,
      actor: { kind: "operator" as const, id: "unknown" },
      actorName: "Operator (unknown)",
      target: { kind: "workspace" as const, id: "w1" },
      targetName: "Demo",
      outcome: "success" as const,
    },
  ],
  isDone: false,
  continueCursor: "cursor-2",
};
const initialResponse = {
  data: pageOneData,
  isPending: false,
  isError: false,
  isFetching: false,
  refetch,
};
const failedNextResponse = {
  data: undefined,
  isPending: false,
  isError: true,
  isFetching: false,
  refetch,
};

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: [string, { cursor?: string | null }] }) => {
    queryCalls += 1;
    const cursor = options.queryKey[1]?.cursor ?? null;
    return cursor === "cursor-2" ? failedNextResponse : initialResponse;
  },
}));
vi.mock("@convex-dev/react-query", () => ({
  convexQuery: (ref: unknown, args: unknown) => ({ queryKey: [String(ref), args] }),
}));
vi.mock("@rumik/convex-api/convex/_generated/api", () => ({
  api: { auditLog: { listAuditEvents: "auditLog:listAuditEvents" } },
}));

import { SecurityLogSettings } from "../security-log-settings";

describe("SecurityLogSettings", () => {
  it("shows the operator actor once, without adding a second kind suffix", () => {
    render(<SecurityLogSettings workspaceId="w1" isAdmin />);
    expect(screen.getByText("Operator (unknown)")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("(operator)");
  });

  it("retries a failed Load more page with refetch instead of leaving the cursor unchanged", () => {
    refetch.mockClear();
    render(<SecurityLogSettings workspaceId="w1" isAdmin />);
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(screen.getByText(/More events could not be loaded/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(queryCalls).toBeGreaterThan(0);
  });
});
