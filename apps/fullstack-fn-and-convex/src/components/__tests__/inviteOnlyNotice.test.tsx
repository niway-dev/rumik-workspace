import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InviteOnlyNotice, safeWaitlistUrl } from "@/components/auth/invite-only-notice";

const mocks = vi.hoisted(() => ({
  providersQuery: vi.fn(),
  env: {
    VITE_CONVEX_URL: "https://example.convex.cloud",
    VITE_WAITLIST_URL: undefined as string | undefined,
  },
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = mocks.providersQuery;
  },
}));
vi.mock("@/env/client", () => ({ env: mocks.env }));

function renderNotice() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <InviteOnlyNotice />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.providersQuery.mockReset();
  mocks.env.VITE_WAITLIST_URL = undefined;
});

describe("safeWaitlistUrl", () => {
  it("keeps an https URL and drops everything else", () => {
    expect(safeWaitlistUrl("https://rumik.dev/waitlist")).toBe("https://rumik.dev/waitlist");
    for (const bad of [
      undefined,
      "",
      "  ",
      "http://rumik.dev",
      "javascript:alert(1)",
      "not a url",
    ]) {
      expect(safeWaitlistUrl(bad)).toBeUndefined();
    }
  });
});

describe("InviteOnlyNotice", () => {
  it("explains that sign-up needs an invitation when the deployment is invite-only", async () => {
    mocks.providersQuery.mockResolvedValue({ google: false, inviteOnly: true });
    renderNotice();
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(/invite-only/i);
    expect(notice).toHaveTextContent(/your invitation was sent to/i);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("adds a Request access link only when VITE_WAITLIST_URL is an https URL", async () => {
    mocks.env.VITE_WAITLIST_URL = "https://rumik.dev/waitlist";
    mocks.providersQuery.mockResolvedValue({ google: true, inviteOnly: true });
    renderNotice();
    const link = await screen.findByRole("link", { name: /request access/i });
    expect(link).toHaveAttribute("href", "https://rumik.dev/waitlist");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
  });

  it("renders nothing on an open deployment, while loading and when the probe fails", async () => {
    mocks.providersQuery.mockResolvedValue({ google: true, inviteOnly: false });
    const { unmount } = renderNotice();
    await vi.waitFor(() => expect(mocks.providersQuery).toHaveBeenCalled());
    expect(screen.queryByRole("status")).toBeNull();
    unmount();

    mocks.providersQuery.mockRejectedValue(new Error("offline"));
    renderNotice();
    await vi.waitFor(() => expect(mocks.providersQuery).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("treats an older server that does not report inviteOnly as open", async () => {
    mocks.providersQuery.mockResolvedValue({ google: true });
    renderNotice();
    await vi.waitFor(() => expect(mocks.providersQuery).toHaveBeenCalled());
    expect(screen.queryByRole("status")).toBeNull();
  });
});
