import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SyncContextProvider } from "@rumik/sync-react";

import { fakeEngine } from "../../issues/__tests__/replicaFixtures";
import { useCreatePrivateDoc } from "../use-create-private-doc";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/docs/use-docs-actions", () => ({
  useDocsActions: () => ({ createDoc: vi.fn() }),
}));

describe("useCreatePrivateDoc", () => {
  it("renders nothing for a sync round that leaves it online", () => {
    const { engine, setStatus } = fakeEngine();
    const store = new MemoryLocalStore();
    let renders = 0;
    renderHook(
      () => {
        renders += 1;
        return useCreatePrivateDoc("acme", "w1");
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <SyncContextProvider engine={engine} store={store}>
            {children}
          </SyncContextProvider>
        ),
      },
    );
    setStatus({ state: "syncing", pending: 1 });
    setStatus({ state: "idle", pending: 0 });
    expect(renders).toBe(1);
  });
});
