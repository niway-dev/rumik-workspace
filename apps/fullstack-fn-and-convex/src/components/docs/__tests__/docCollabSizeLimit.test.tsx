import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BODY_LIMIT_BYTES, bodyBytesOf } from "@rumik/domain/docs";
import { attachDocCollab, type DocCollabApi } from "@rumik/sync-react";
import { DocsPageEditor, type DescriptionEditorPort } from "@rumik/web-ui";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
});

function paragraphsDoc(paragraphs: string[]) {
  return {
    type: "doc" as const,
    content: paragraphs.map((text) => ({
      type: "paragraph" as const,
      content: [{ type: "text" as const, text }],
    })),
  };
}

describe("attachDocCollab with DocSizeGuard on oversized handover merge", () => {
  it("keeps solo text merged over a near-cap session past 512 KiB, shows the oversized alert, and keeps it undoable", async () => {
    const baseParas = Array.from({ length: 20 }, (_, i) => `p${i}:` + "a".repeat(24 * 1024));
    baseParas.unshift("start");
    baseParas.push("end");
    const baseDoc = paragraphsDoc(baseParas);

    const sessionDoc = paragraphsDoc([
      ...baseParas.slice(0, -1),
      "REMOTE:" + "r".repeat(20 * 1024),
    ]);
    expect(bodyBytesOf(sessionDoc)).toBeLessThan(BODY_LIMIT_BYTES);

    let port: DescriptionEditorPort | null = null;
    render(
      <DocsPageEditor
        body={{ rev: 1, content: baseDoc }}
        onCollabPort={(next) => {
          port = next;
        }}
        onSave={async () => ({ status: "saved", rev: 1 })}
        onReload={async () => null}
        onNotify={() => {}}
        menus={{ editorMenus: {}, onTagClick: vi.fn() }}
        members={[]}
      />,
    );
    expect(port).not.toBeNull();

    // Type ~20 KiB into the first paragraph solo: total stays under 512 KiB, and step is well under 64 KiB.
    const soloAddition = "SOLO:" + "s".repeat(20 * 1024);
    act(() => {
      const state = port!.getState();
      port!.dispatch(state.tr.insertText(soloAddition, 1));
    });
    expect(bodyBytesOf(port!.getState().doc.toJSON())).toBeLessThan(BODY_LIMIT_BYTES);
    expect(port!.isDirty()).toBe(true);

    const api: DocCollabApi = {
      enterOt: async () => ({ otEpoch: 1, baseBodyRev: 1 }),
      getSnapshot: async () => ({ version: 1, content: JSON.stringify(sessionDoc) }),
      getSteps: async () => ({ steps: [], clientIds: [], version: 1 }),
      submitSteps: async () => ({ status: "synced" }),
      submitSnapshot: async () => {},
      watchLatestVersion: () => () => {},
      heartbeat: async () => ({ sessionToken: "tok" }),
      leave: async () => {},
      watchPresence: () => () => {},
      mergeIncoming: async () => ({ content: sessionDoc }),
    };

    const onDiverged = vi.fn();
    const onFailure = vi.fn();

    let session: Awaited<ReturnType<typeof attachDocCollab>> | undefined;
    await act(async () => {
      session = await attachDocCollab({
        api,
        port: port!,
        onDiverged,
        onFailure,
      });
    });

    try {
      const mergedJson = JSON.stringify(port!.getState().doc.toJSON());
      expect(bodyBytesOf(port!.getState().doc.toJSON())).toBeGreaterThan(BODY_LIMIT_BYTES);
      expect(mergedJson).toContain("SOLO:");
      expect(mergedJson).toContain("REMOTE:");
      expect(onDiverged).not.toHaveBeenCalled();
      expect(onFailure).not.toHaveBeenCalled();
      expect(
        screen.getByText(
          "This document is over its size limit. Recent changes are visible here but not saved yet. Make it smaller to save them.",
        ),
      ).toBeInTheDocument();

      // Merged solo text stays undoable (not stamped with `addToHistory: false`).
      const textbox = screen.getByRole("textbox", { name: "Doc body" });
      act(() => {
        fireEvent.keyDown(textbox, { key: "z", ctrlKey: true });
      });
      expect(JSON.stringify(port!.getState().doc.toJSON())).not.toContain("SOLO:");
      expect(JSON.stringify(port!.getState().doc.toJSON())).toContain("REMOTE:");
    } finally {
      session?.detach();
    }
  });
});
