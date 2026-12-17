import { commands } from "@/bindings";

/**
 * Opens an address in the member's browser. The Rust command refuses any address that is not https
 * (or http to loopback) and rejects, so a click would do nothing. The rejection is caught and the
 * address is shown, so the member can open it by hand.
 */
export function openExternalUrl(url: string): void {
  commands.openExternalUrl(url).catch(() => {
    window.alert(`This address cannot be opened from the app. Open it in your browser:\n${url}`);
  });
}
