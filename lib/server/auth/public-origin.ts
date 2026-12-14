/** The canonical browser origin, configured only for the public HTTPS deployment. */
export function configuredPublicOrigin(): string | null {
  const value = process.env.V3_PUBLIC_APP_ORIGIN;
  if (!value) return null;
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("V3_PUBLIC_APP_ORIGIN is invalid"); }
  if (url.protocol !== "https:" || url.origin !== value || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("V3_PUBLIC_APP_ORIGIN must be an exact HTTPS origin");
  }
  return value;
}

export function expectedRequestOrigin(request: Request): string {
  const configured = configuredPublicOrigin();
  if (!configured) return new URL(request.url).origin;
  // Host is checked independently of forwarding headers. The reverse proxy
  // must preserve the public Host, as the current deployment already does.
  if (new URL(request.url).host !== new URL(configured).host || request.headers.get("host") !== new URL(configured).host) {
    throw new Error("Public application Host mismatch");
  }
  return configured;
}

export function requestIsSecure(request: Request): boolean {
  return new URL(request.url).protocol === "https:" || (configuredPublicOrigin() !== null && expectedRequestOrigin(request) === configuredPublicOrigin());
}
