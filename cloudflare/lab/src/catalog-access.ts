import { createRemoteJWKSet, jwtVerify } from "jose";

export type CatalogRole = "reader" | "collector";
export type AuthorizeCatalog = (request: Request, role: CatalogRole) => Promise<boolean>;

export interface AccessConfig {
  issuer: string;
  readerAudience: string;
  collectorAudience: string;
  ownerEmail: string;
  collectorClientId: string;
}

export function accessAuthorizer(config: AccessConfig): AuthorizeCatalog {
  if (
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(config.issuer) ||
    !config.readerAudience || !config.collectorAudience ||
    config.readerAudience === config.collectorAudience ||
    !config.ownerEmail || !config.collectorClientId
  ) {
    throw new Error("Private catalog Access settings are missing or invalid");
  }
  const keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", config.issuer));

  return async (request, role) => {
    const token = request.headers.get("Cf-Access-Jwt-Assertion");
    if (!token || token.length > 8192) return false;

    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer: config.issuer,
        audience: role === "reader" ? config.readerAudience : config.collectorAudience,
        algorithms: ["RS256"],
        requiredClaims: ["iat", "exp", "type"],
      });
      if (payload.type !== "app") return false;
      if (role === "collector") {
        return payload.sub === "" && payload.common_name === config.collectorClientId;
      }
      return typeof payload.sub === "string" && payload.sub.length > 0 &&
        typeof payload.email === "string" && payload.email.toLowerCase() === config.ownerEmail.toLowerCase() &&
        payload.common_name === undefined;
    } catch {
      return false;
    }
  };
}
