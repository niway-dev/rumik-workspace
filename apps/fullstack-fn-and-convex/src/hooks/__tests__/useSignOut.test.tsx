import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const signOut = vi.hoisted(() => vi.fn());
const getSession = vi.hoisted(() => vi.fn());
const wipeMemberReplicas = vi.hoisted(() => vi.fn());
const hasLocalCopy = vi.hoisted(() => vi.fn());
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/auth-client", () => ({ authClient: { signOut, getSession } }));
vi.mock("@/lib/sync/open-web-replica", () => ({ hasLocalCopy, wipeMemberReplicas }));
vi.mock("@/env/client", () => ({ env: { VITE_CONVEX_URL: "https://example.convex.cloud" } }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useRouter: () => ({ invalidate: async () => {} }),
}));

import { keepLastSession, readLastSession, signOutCount } from "@/lib/auth/last-session";
import { useSignOut } from "../use-session";

function setup(beforeLeaving?: () => Promise<void>, options?: { stay?: boolean }) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
  );
  return renderHook(() => useSignOut(beforeLeaving, options), { wrapper });
}

beforeEach(() => {
  signOut.mockReset();
  navigate.mockReset();
  getSession.mockReset();
  getSession.mockResolvedValue({ data: { user: { id: "ada" } }, error: null });
  wipeMemberReplicas.mockReset();
  hasLocalCopy.mockReset();
  hasLocalCopy.mockResolvedValue(false);
});

describe("useSignOut", () => {
  it("empties the local replica only after the server ended the session, then leaves", async () => {
    const order: string[] = [];
    signOut.mockImplementation(async () => order.push("server"));
    const { result } = setup(async () => void order.push("local"));
    await result.current.mutateAsync();
    expect(order).toEqual(["server", "local"]);
    expect(navigate).toHaveBeenCalledWith({ to: "/auth/login" });
  });

  it("forgets the session even when emptying the replica fails", async () => {
    signOut.mockResolvedValue({ data: { success: true }, error: null });
    keepLastSession({ token: "token-ada", userId: "ada" }, signOutCount());
    const { result } = setup(() => Promise.reject(new Error("replica is locked")));
    await expect(result.current.mutateAsync()).rejects.toThrow("replica is locked");
    expect(readLastSession()).toBeNull();
  });

  it("keeps the replica and stays on the page when the server sign-out fails", async () => {
    signOut.mockRejectedValue(new TypeError("Failed to fetch"));
    const beforeLeaving = vi.fn(async () => {});
    const { result } = setup(beforeLeaving);
    await expect(result.current.mutateAsync()).rejects.toThrow("Failed to fetch");
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(beforeLeaving).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("stays on the current route when stay is true", async () => {
    signOut.mockResolvedValue({ data: { success: true }, error: null });
    const { result } = setup(undefined, { stay: true });
    await result.current.mutateAsync();
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("treats a Better Auth error result as a sign-out failure", async () => {
    signOut.mockResolvedValue({ data: null, error: { message: "Session error" } });
    const beforeLeaving = vi.fn(async () => {});
    const { result } = setup(beforeLeaving);
    await expect(result.current.mutateAsync()).rejects.toThrow("Session error");
    expect(beforeLeaving).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  const ADA = { deploymentUrl: "https://example.convex.cloud", userId: "ada" };

  it("erases the copy of the member it signed out when no replica is open", async () => {
    signOut.mockResolvedValue({ data: { success: true }, error: null });
    const { result } = setup();
    await result.current.mutateAsync();
    expect(wipeMemberReplicas).toHaveBeenCalledExactlyOnceWith(ADA);
  });

  it("still leaves when erasing fails after the server ended the session", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    wipeMemberReplicas.mockRejectedValue(new Error("folder is locked"));
    signOut.mockResolvedValue({ data: { success: true }, error: null });
    const { result } = setup();
    await expect(result.current.mutateAsync()).resolves.toBe(true);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/auth/login" }));
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("leaves the erasing to the caller that has a replica open", async () => {
    signOut.mockResolvedValue({ data: { success: true }, error: null });
    const { result } = setup(async () => {});
    await result.current.mutateAsync();
    expect(wipeMemberReplicas).not.toHaveBeenCalled();
  });

  it("signs out without erasing when reading the session throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    getSession.mockRejectedValue(new TypeError("Failed to fetch"));
    signOut.mockResolvedValue({ data: { success: true }, error: null });
    const { result } = setup();
    await expect(result.current.mutateAsync()).resolves.toBe(true);
    expect(wipeMemberReplicas).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("erases nothing when the session had already ended", async () => {
    getSession.mockResolvedValue({ data: null, error: null });
    signOut.mockResolvedValue({ data: { success: true }, error: null });
    keepLastSession({ token: "token-ada", userId: "ada" }, signOutCount());
    const { result } = setup();
    await expect(result.current.mutateAsync()).resolves.toBe(true);
    expect(hasLocalCopy).not.toHaveBeenCalled();
    expect(wipeMemberReplicas).not.toHaveBeenCalled();
  });

  it("reports a cancelled sign-out and does not leave the page", async () => {
    hasLocalCopy.mockResolvedValue(true);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { result } = setup();
    await expect(result.current.mutateAsync()).resolves.toBe(false);
    expect(signOut).not.toHaveBeenCalled();
    expect(wipeMemberReplicas).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
});
