import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ providersQuery: vi.fn() }));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = mocks.providersQuery;
  },
}));
vi.mock("@/env/client", () => ({ env: { VITE_CONVEX_URL: "https://x.convex.cloud" } }));

import { useAuthProviders } from "@/components/auth/use-auth-providers";

function Probe() {
  const { isPending, isAnswered } = useAuthProviders();
  return <p>{`${String(isPending)}|${String(isAnswered)}`}</p>;
}

afterEach(() => {
  mocks.providersQuery.mockReset();
});

describe("useAuthProviders", () => {
  it("settles a stalled probe after its deadline instead of leaving loading open", async () => {
    mocks.providersQuery.mockReturnValue(new Promise(() => {}));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
    expect(screen.getByText("true|false")).toBeInTheDocument();
    expect(await screen.findByText("false|false", {}, { timeout: 6_000 })).toBeInTheDocument();
  });
});
