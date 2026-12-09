import { githubRelease } from "./github-release.ts";
import { accessAuthorizer } from "./catalog-access.ts";
import { catalogResponse, privateCatalog } from "./private-catalog.ts";

interface PrivateEnv {
  CATALOG_DB: D1Database;
  ACCESS_ISSUER: string;
  ACCESS_READER_AUD: string;
  ACCESS_COLLECTOR_AUD: string;
  ACCESS_OWNER_EMAIL: string;
  ACCESS_COLLECTOR_CLIENT_ID: string;
  PRIVATE_PHONE_VIEW?: string;
  MOBILE_SNAPSHOT?: Fetcher;
  LIVE_GITHUB_RELEASE?: string;
}

let handler: ReturnType<typeof privateCatalog> | undefined;

export default {
  async fetch(request, env) {
    if (!handler) {
      try {
        handler = privateCatalog(accessAuthorizer({
          issuer: env.ACCESS_ISSUER,
          readerAudience: env.ACCESS_READER_AUD,
          collectorAudience: env.ACCESS_COLLECTOR_AUD,
          ownerEmail: env.ACCESS_OWNER_EMAIL,
          collectorClientId: env.ACCESS_COLLECTOR_CLIENT_ID,
        }), env.PRIVATE_PHONE_VIEW === "1");
      } catch {
        return catalogResponse({ error: "Catalog unavailable" }, 503);
      }
    }
    return handler(request, env.CATALOG_DB, env.MOBILE_SNAPSHOT, env.LIVE_GITHUB_RELEASE === "1" ? githubRelease : undefined);
  },
} satisfies ExportedHandler<PrivateEnv>;
