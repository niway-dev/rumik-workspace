/** GitHub's own pages are the only places these flows may send the browser to. */
const isGitHubUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "github.com";
  } catch {
    return false;
  }
};

/** Leaves for a GitHub page the server minted (install or authorize); anything else is refused. */
export function goToGitHub(url: string): void {
  if (!isGitHubUrl(url)) throw new Error("The server returned an unexpected GitHub address.");
  window.location.assign(url);
}

/**
 * GitHub's Manifest Flow takes a form POST of the manifest JSON, not a link: build the form and
 * submit it, so the browser lands on GitHub's "create App" page with the manifest filled in.
 */
export function postManifestToGitHub(formActionUrl: string, manifestJson: string): void {
  if (!isGitHubUrl(formActionUrl)) {
    throw new Error("The server returned an unexpected GitHub address.");
  }
  const form = document.createElement("form");
  form.method = "post";
  form.action = formActionUrl;
  const field = document.createElement("input");
  field.type = "hidden";
  field.name = "manifest";
  field.value = manifestJson;
  form.append(field);
  document.body.append(form);
  form.submit();
}
