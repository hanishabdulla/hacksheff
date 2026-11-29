export const ACCOUNT_RETURN_EVENT = "markr-account-return";

export interface Auth0Configuration {
  domain: string;
  clientId: string;
}

/** Auth0 domain/client ID are public SPA identifiers, never a client secret. */
export function readAuth0Configuration(
  env: Record<string, unknown>,
): Auth0Configuration | null {
  const domainValue = String(env.VITE_AUTH0_DOMAIN || "").trim();
  const clientId = String(env.VITE_AUTH0_CLIENT_ID || "").trim();
  if (!domainValue && !clientId) return null;
  if (!domainValue || !clientId || !/^[A-Za-z0-9_-]{8,256}$/.test(clientId))
    throw new Error("Configure both the Auth0 domain and SPA client ID.");
  const url = new URL(
    domainValue.includes("://") ? domainValue : `https://${domainValue}`,
  );
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(url.hostname)
  )
    throw new Error(
      "Use the Auth0 tenant hostname or an HTTPS custom domain without a path.",
    );
  return { domain: url.hostname.toLowerCase(), clientId };
}

/** Never allow OAuth application state to redirect to another site. */
export function safeReturnPath(value: unknown, origin: string): string {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//")
  )
    return "/";
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin) return "/";
    // The OAuth response belongs to the SDK, not the restored notebook URL.
    for (const key of ["code", "state", "error", "error_description"])
      url.searchParams.delete(key);
    return url.pathname + url.search + url.hash;
  } catch {
    return "/";
  }
}
