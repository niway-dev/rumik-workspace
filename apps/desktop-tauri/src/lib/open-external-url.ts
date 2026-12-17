import { commands } from "@/bindings";

/**
 * Opens an address in the member's browser. The Rust command refuses any address that is not https
 * (or http to loopback) and rejects. The app builds these addresses from the server's origin, so a
 * refusal means a misconfigured server. Browser dialogs (`window.alert`) are not reliable in the
 * Tauri webview (WKWebView on macOS shows none), so the address is copied to the clipboard and the
 * refusal is logged instead of failing in silence.
 */
export function openExternalUrl(url: string): void {
  commands.openExternalUrl(url).catch((error: unknown) => {
    console.error(
      `The app refused to open ${url}; the address was copied to the clipboard.`,
      error,
    );
    void navigator.clipboard?.writeText(url).catch(() => {});
  });
}
