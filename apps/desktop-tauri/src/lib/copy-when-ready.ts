/**
 * Copies a text that is still being read. WebKit only lets a click write to the clipboard at once,
 * so a write after an `await` can be refused; a `ClipboardItem` takes the pending text inside the
 * click. Without one (or when it is refused) the text is written once it arrives. Rejects when the
 * text cannot be read or copied.
 */
export async function copyWhenReady(text: Promise<string>): Promise<void> {
  if (typeof ClipboardItem !== "undefined") {
    try {
      const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return;
    } catch {
      // The plain write below reports what is really wrong.
    }
  }
  await navigator.clipboard.writeText(await text);
}
