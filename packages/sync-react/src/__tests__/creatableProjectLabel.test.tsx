import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  LABEL_PALETTE,
  labelColorAt,
  useCreatableProjectAndLabel,
  type CreateAdapter,
} from "../creatable-project-label";

describe("labelColorAt", () => {
  it("rotates through the v5 palette and wraps", () => {
    expect(LABEL_PALETTE).toEqual([
      "#9A8BC4",
      "#6E93C4",
      "#6FA888",
      "#C9A45C",
      "#C98268",
      "#5EA8B0",
    ]);
    expect(labelColorAt(0)).toBe("#9A8BC4");
    expect(labelColorAt(5)).toBe("#5EA8B0");
    expect(labelColorAt(6)).toBe("#9A8BC4");
    expect(labelColorAt(-1)).toBe("#5EA8B0");
  });
});

describe("useCreatableProjectAndLabel", () => {
  it("creates a project in the scope with a fresh operation id and no colour", async () => {
    const create = vi.fn<CreateAdapter>(async () => "p1");
    const { result } = renderHook(() =>
      useCreatableProjectAndLabel({ scopeKey: "team:t1", labelCount: 0, create }),
    );
    await expect(result.current.onCreateProject("Launch")).resolves.toBe("p1");
    const [kind, input] = create.mock.calls[0]!;
    expect(kind).toBe("project");
    expect(input).toMatchObject({ scopeKey: "team:t1", name: "Launch" });
    expect(input.operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(input.color).toBeUndefined();
  });

  it("gives each new label the next palette colour, counting from the existing labels", async () => {
    const create = vi.fn<CreateAdapter>(async () => "l1");
    const { result } = renderHook(() =>
      useCreatableProjectAndLabel({ scopeKey: "team:t1", labelCount: 4, create }),
    );
    await result.current.onCreateLabel("A");
    await result.current.onCreateLabel("B");
    await result.current.onCreateLabel("C");
    expect(create.mock.calls.map(([, input]) => input.color)).toEqual([
      labelColorAt(4),
      labelColorAt(5),
      labelColorAt(6),
    ]);
    expect(create.mock.calls[0]![1].operationId).not.toBe(create.mock.calls[1]![1].operationId);
  });

  it("propagates a failed create to the caller", async () => {
    const create = vi.fn<CreateAdapter>(async () => {
      throw new Error("boom");
    });
    const { result } = renderHook(() =>
      useCreatableProjectAndLabel({ scopeKey: "team:t1", labelCount: 0, create }),
    );
    await expect(result.current.onCreateLabel("X")).rejects.toThrow("boom");
  });
});
