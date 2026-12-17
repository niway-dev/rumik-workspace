/**
 * The web address of one issue, the one the web peek's copy-link button copies: the team's issue
 * list with `?peek=` set to the issue's token. `null` while the workspace slug or the team key is
 * not on this device, so the desktop offers no link it cannot build.
 */
export function issueLinkOf(options: {
  webUrl: string;
  slug: string | null;
  teamKey: string;
  token: string | null;
}): string | null {
  const base = options.webUrl.replace(/\/+$/, "");
  if (base === "" || options.slug === null || options.teamKey === "" || options.token === null) {
    return null;
  }
  return `${base}/w/${options.slug}/team/${options.teamKey}/issues?peek=${encodeURIComponent(options.token)}`;
}
