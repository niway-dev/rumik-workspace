/**
 * Copies a text that is still being read. WebKit can refuse a clipboard write made after an
 * `await`, so a `ClipboardItem` takes the pending text inside the click.
 */
export async function copyWhenReady(text: Promise<string>): Promise<void> {
  if (typeof ClipboardItem !== "undefined") {
    try {
      const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
      // If the clipboard never takes the blob, only the plain write below reports the failure.
      blob.catch(() => {});
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return;
    } catch {
      // Falls through to the plain write.
    }
  }
  await navigator.clipboard.writeText(await text);
}
