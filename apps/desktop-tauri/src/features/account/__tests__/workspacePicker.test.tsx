import { render } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePicker } from "../workspace-picker";

const A = { workspaceId: "ws-a", name: "Acme", slug: "acme", role: "owner" };

beforeEach(() => localStorage.clear());

describe("workspace picker", () => {
  it("opens a single workspace once, even when its list is re-sent and effects re-run", () => {
    const onSelect = vi.fn();
    const view = render(
      <StrictMode>
        <WorkspacePicker workspaces={[A]} webUrl="https://web.example" onSelect={onSelect} />
      </StrictMode>,
    );
    // A live query answers with a new array each time it updates.
    view.rerender(
      <StrictMode>
        <WorkspacePicker workspaces={[{ ...A }]} webUrl="https://web.example" onSelect={onSelect} />
      </StrictMode>,
    );
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("ws-a");
  });
});
