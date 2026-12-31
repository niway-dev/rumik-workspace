/** The deployment name a dev badge shows for a Convex URL, or its host with a port. */
export function deploymentLabel(deploymentUrl: string): string | null {
  const value = deploymentUrl.trim();
  if (value === "") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.host === "") return null;
  if (url.protocol === "https:" && url.port === "" && url.hostname.endsWith(".convex.cloud")) {
    const name = url.hostname.slice(0, -".convex.cloud".length);
    if (name !== "") return name;
  }
  return url.host;
}
