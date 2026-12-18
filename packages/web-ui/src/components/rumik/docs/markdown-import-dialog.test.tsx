import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MarkdownImportDialog,
  type ImportDestination,
  type MarkdownImportDialogProps,
  type NativeDropEvent,
} from "./markdown-import-dialog";

afterEach(cleanup);

const destinations: ImportDestination[] = [
  { scopeKey: "user:me", kind: "drafts", label: "Drafts", folders: [], existingTitles: [] },
  {
    scopeKey: "team:dev",
    kind: "team",
    label: "Dev",
    folders: [{ id: "f1", label: "Specs" }],
    existingTitles: ["Roadmap"],
  },
];

const good = (name: string, body = "# " + name + "\n\nText") =>
  new File([body], `${name}.md`, { type: "text/markdown" });
const withHtml = new File(["# Title\n\n1\n2\n3\n4\n5\n6\n<div>x</div>\n10\n"], "bad.md", {
  type: "text/markdown",
});

function setup(extra: Partial<MarkdownImportDialogProps> = {}) {
  const onImportFile = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <MarkdownImportDialog
      open
      onOpenChange={() => undefined}
      destinations={destinations}
      online
      onImportFile={onImportFile}
      {...extra}
    />,
  );
  const pick = async (...files: File[]) => {
    const input = screen.getByLabelText("Choose Markdown files") as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files } });
    });
  };
  return { ...view, onImportFile, pick };
}

describe("MarkdownImportDialog", () => {
  it("blocks a file with raw HTML on line 9 and keeps a valid file in the same drop ready", async () => {
    const x = setup();
    await x.pick(withHtml, good("Ready"));
    const blocked = await screen.findByRole("listitem", { name: /bad\.md/ });
    expect(within(blocked).getByText("raw HTML at line 9 (html)")).toBeTruthy();
    const marked = blocked.querySelector('[data-highlight="true"]');
    expect(marked?.textContent).toContain("<div>x</div>");
    expect(marked?.textContent).toContain("9");
    const ready = screen.getByRole("listitem", { name: /Ready\.md/ });
    expect(within(ready).getByText("Ready")).toBeTruthy();
    expect(within(ready).getByText(/first heading/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Import 1 to drafts" })).toBeTruthy();
  });

  it("defaults to private drafts and says who can read; choosing a team publishes", async () => {
    const x = setup();
    await x.pick(good("One"), good("Two"));
    expect(await screen.findByRole("button", { name: "Import 2 to drafts" })).toBeTruthy();
    expect(screen.getByText(/Only you can read/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Destination"), { target: { value: "team:dev" } });
    const publish = screen.getByRole("button", { name: "Publish 2 to Dev" });
    expect(publish.getAttribute("data-intent")).toBe("publish");
    expect(screen.getByText(/Everyone in Dev can read/)).toBeTruthy();
    expect(screen.getByLabelText("Folder")).toBeTruthy();
  });

  it("disables the import offline and says why", async () => {
    const x = setup({ online: false });
    await x.pick(good("One"));
    const button = await screen.findByRole("button", { name: "Import 1 to drafts" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Import needs a connection. Documents are created live.")).toBeTruthy();
    expect(x.onImportFile).not.toHaveBeenCalled();
  });

  it("offers Import as new or Skip for a same-title document, skipping by default", async () => {
    const x = setup();
    await x.pick(good("Roadmap"), good("Fresh"));
    await screen.findByRole("listitem", { name: /Fresh\.md/ });
    fireEvent.change(screen.getByLabelText("Destination"), { target: { value: "team:dev" } });
    const row = screen.getByRole("listitem", { name: /Roadmap\.md/ });
    expect(within(row).getByText(/already exists/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Publish 1 to Dev" })).toBeTruthy();
    fireEvent.click(within(row).getByRole("radio", { name: "Import as new" }));
    expect(screen.getByRole("button", { name: "Publish 2 to Dev" })).toBeTruthy();
  });

  it("imports each ready file with its title and the chosen destination", async () => {
    const x = setup();
    await x.pick(withHtml, good("Alpha"));
    fireEvent.click(await screen.findByRole("button", { name: "Import 1 to drafts" }));
    await waitFor(() => expect(x.onImportFile).toHaveBeenCalledTimes(1));
    const item = x.onImportFile.mock.calls[0]![0];
    expect(item).toMatchObject({
      scopeKey: "user:me",
      fileName: "Alpha.md",
      fields: { title: "Alpha" },
    });
    expect(item.content.type).toBe("doc");
    expect(typeof item.entryId).toBe("string");
    expect(await screen.findByText("Imported")).toBeTruthy();
  });

  it("applies frontmatter status and tags only when the toggle is on", async () => {
    const withMeta = good("Meta", "---\nstatus: in_review\ntags: [a, b]\n---\n\nBody");
    const x = setup();
    await x.pick(withMeta);
    const row = await screen.findByRole("listitem", { name: /Meta\.md/ });
    expect(within(row).getByText(/in_review/)).toBeTruthy();
    expect(within(row).getByText(/a, b/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Import 1 to drafts" }));
    await waitFor(() => expect(x.onImportFile).toHaveBeenCalledTimes(1));
    expect(x.onImportFile.mock.calls[0]![0].fields).toEqual({ title: "Meta" });
  });

  it("applies status and tags when the owner opts in", async () => {
    const withMeta = good("Meta", "---\nstatus: in_review\ntags: [a, b]\n---\n\nBody");
    const x = setup();
    await x.pick(withMeta);
    fireEvent.click(await screen.findByLabelText(/Apply status and tags/));
    fireEvent.click(screen.getByRole("button", { name: "Import 1 to drafts" }));
    await waitFor(() => expect(x.onImportFile).toHaveBeenCalledTimes(1));
    expect(x.onImportFile.mock.calls[0]![0].fields).toEqual({
      title: "Meta",
      status: "in_review",
      tags: ["a", "b"],
    });
  });

  it("reports a failed file and still imports the others", async () => {
    const x = setup();
    x.onImportFile.mockImplementation(async (item: { fileName: string }) => {
      if (item.fileName === "One.md") throw new Error("Document limit reached");
    });
    await x.pick(good("One"), good("Two"));
    fireEvent.click(await screen.findByRole("button", { name: "Import 2 to drafts" }));
    await waitFor(() => expect(x.onImportFile).toHaveBeenCalledTimes(2));
    const failed = await screen.findByRole("listitem", { name: /One\.md/ });
    expect(within(failed).getByText(/Document limit reached/)).toBeTruthy();
    const done = screen.getByRole("listitem", { name: /Two\.md/ });
    expect(within(done).getByText("Imported")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Import 1 to drafts" })).toBeTruthy();
  });

  it("ignores files that are not Markdown", async () => {
    const x = setup();
    await x.pick(new File(["x"], "notes.txt", { type: "text/plain" }), good("Ok"));
    expect(await screen.findByRole("listitem", { name: /Ok\.md/ })).toBeTruthy();
    expect(screen.queryByRole("listitem", { name: /notes\.txt/ })).toBeNull();
    expect(screen.getByText(/Skipped notes\.txt/)).toBeTruthy();
  });

  it("gives the same rows for a native desktop drop as for the picker", async () => {
    let handler: ((event: NativeDropEvent) => void) | undefined;
    const unsubscribe = vi.fn();
    setup({
      subscribeNativeDrop: (next) => {
        handler = next;
        return unsubscribe;
      },
    });
    await act(async () => {
      handler?.({
        type: "drop",
        files: [
          { name: "Native.md", text: "# Native\n\nBody" },
          { name: "Bad.md", text: "ok\n\n<b>x</b>\n" },
        ],
      });
    });
    const ok = await screen.findByRole("listitem", { name: /Native\.md/ });
    expect(within(ok).getByText("Native")).toBeTruthy();
    const bad = screen.getByRole("listitem", { name: /Bad\.md/ });
    expect(within(bad).getByText("raw HTML at line 3 (html)")).toBeTruthy();
  });

  it("unsubscribes from native drops when closed", () => {
    const unsubscribe = vi.fn();
    const { unmount } = setup({ subscribeNativeDrop: () => unsubscribe });
    unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("reopens on private drafts with an empty list", async () => {
    const x = setup();
    await x.pick(good("One"));
    fireEvent.change(await screen.findByLabelText("Destination"), {
      target: { value: "team:dev" },
    });
    x.rerender(
      <MarkdownImportDialog
        open={false}
        onOpenChange={() => undefined}
        destinations={destinations}
        online
        onImportFile={x.onImportFile}
      />,
    );
    x.rerender(
      <MarkdownImportDialog
        open
        onOpenChange={() => undefined}
        destinations={destinations}
        online
        onImportFile={x.onImportFile}
      />,
    );
    expect(screen.queryByRole("listitem")).toBeNull();
    expect((screen.getByLabelText("Destination") as HTMLSelectElement).value).toBe("user:me");
  });

  it("never sends a folder that the destination no longer has", async () => {
    const x = setup();
    await x.pick(good("One"));
    fireEvent.change(await screen.findByLabelText("Destination"), {
      target: { value: "team:dev" },
    });
    fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "f1" } });
    const withoutFolder: ImportDestination[] = [{ ...destinations[1]!, folders: [] }];
    x.rerender(
      <MarkdownImportDialog
        open
        onOpenChange={() => undefined}
        destinations={withoutFolder}
        online
        onImportFile={x.onImportFile}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Publish 1 to Dev" }));
    await waitFor(() => expect(x.onImportFile).toHaveBeenCalledTimes(1));
    expect(x.onImportFile.mock.calls[0]?.[0]).not.toHaveProperty("folderId");
  });

  it("blocks a file over the limit without reading it", async () => {
    const x = setup();
    const huge = good("Huge");
    Object.defineProperty(huge, "size", { value: 600 * 1024 });
    const read = vi.spyOn(FileReader.prototype, "readAsText");
    await x.pick(huge);
    const row = await screen.findByRole("listitem", { name: /Huge\.md/ });
    expect(within(row).getByText(/tooLarge/)).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
  });

  it("holds at most 20 files in total across picks", async () => {
    const x = setup();
    await x.pick(...Array.from({ length: 15 }, (_, index) => good(`A${index}`)));
    await screen.findAllByRole("listitem");
    await x.pick(...Array.from({ length: 10 }, (_, index) => good(`B${index}`)));
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(20));
    expect(screen.getAllByText(/too many files/)).toHaveLength(5);
  });
});
