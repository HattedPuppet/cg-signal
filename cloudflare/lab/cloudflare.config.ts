import { bindings, defineConfig, exports as workerExports, triggers } from "cf/config";
import type { AccessConfig } from "./src/catalog-access.ts";
import { MAX_PROBE_WINDOW_MS, PRIMARY_CRON, PROBE_CRON, RETRY_CRON } from "./src/native-schedule.ts";

const compatibilityDate = "2026-11-28";
const localDatabaseId = "1ad035c3-ab1c-49e3-9ceb-c01c8070ba9b";
const localCollectorId = "bdc2d19a-2808-4731-8cfd-0472033c15ac";
// Set only after approving a cloud experiment with a dedicated synthetic database.
const cloudDatabaseId: string | undefined = undefined;

type PrivateSettings = AccessConfig & { databaseId: string };
const nodeProcess = (globalThis as unknown as {
  process: { env: Record<string, string | undefined>; loadEnvFile(path: string): void };
}).process;
const snapshotRequested = nodeProcess.env.CG_SIGNAL_STAGING_PUBLIC_SNAPSHOT === "1";
const nativeProbeUntil = nodeProcess.env.CG_SIGNAL_SHADOW_PROBE_UNTIL;

export default defineConfig(({ mode }) => {
  if (mode === "pin-sync") {
    const name = "cg-signal-pin-sync";
    return {
      worker: {
        name,
        entrypoint: "./src/pin-sync.ts",
        compatibilityDate,
        workersDev: true,
        previewUrls: false,
        exports: { PinStore: workerExports.durableObject({ storage: "sqlite" }) },
        env: {
          PIN_STORE: bindings.durableObject({ worker: name, exportName: "PinStore" }),
          PIN_LIMIT: bindings.rateLimit({ namespace: "81227", simple: { limit: 60, period: 60 } }),
        },
      },
    };
  }
  if (mode === "native-collector-local" || mode === "native-collector-shadow") {
    const local = mode === "native-collector-local";
    const env = local ? {} : configEnv([".env.private-pilot.local", ".env.private-staging.local", ".env.native-collector-shadow.local"]);
    const id = (local ? localCollectorId : env.CG_SIGNAL_SHADOW_DATABASE_ID ?? "").toLowerCase();
    const excluded = [localDatabaseId, localCollectorId, cloudDatabaseId, env.CG_SIGNAL_PILOT_DATABASE_ID, env.CG_SIGNAL_STAGING_DATABASE_ID];
    const expiresAt = local ? "local-only" : env.CG_SIGNAL_SHADOW_EXPIRES_AT ?? "";
    const duration = Date.parse(expiresAt) - Date.now();
    if (!local && (env.CG_SIGNAL_ENABLE_SHADOW_CRON !== "1" || !(duration > 0 && duration <= 8 * 86_400_000) ||
        !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || excluded.some(other => other?.toLowerCase() === id))) {
      throw new Error("Native shadow Cron requires explicit enablement, a dedicated shadow D1, and a deadline within eight days.");
    }
    const probe = local ? undefined : nativeProbeUntil;
    if (probe) {
      const deadline = Date.parse(probe);
      const remaining = deadline - Date.now();
      if (!(remaining > 0 && remaining <= MAX_PROBE_WINDOW_MS && deadline <= Date.parse(expiresAt))) {
        throw new Error("An explicit diagnostic deadline within the existing shadow window is required.");
      }
    }
    return {
      worker: {
        name: "cg-signal-native-collector",
        entrypoint: "./src/native-collector.ts",
        compatibilityDate,
        workersDev: false,
        previewUrls: false,
        env: {
          COLLECTOR_DB: bindings.d1({ id, dev: { remote: false } }),
          SHADOW_EXPIRES_AT: bindings.text(expiresAt),
          ...(probe ? { SHADOW_PROBE_UNTIL: bindings.text(probe) } : {}),
        },
        observability: { enabled: true, logs: { enabled: true, invocationLogs: true } },
        // UTC: 06:00 JST primary, 07:00 JST retry, as in native-schedule.ts.
        triggers: [PRIMARY_CRON, RETRY_CRON, ...(probe ? [PROBE_CRON] : [])].map(schedule => triggers.scheduled({ schedule })),
      },
    };
  }
  if (mode === "private-pilot" || mode === "private-staging") {
    const staging = mode === "private-staging";
    const env = configEnv([".env.private-pilot.local", ".env.private-staging.local", ".env.native-collector-shadow.local"]);
    const peer = staging ? "CG_SIGNAL_PILOT_" : "CG_SIGNAL_STAGING_";
    const prefix = staging ? "CG_SIGNAL_STAGING_" : "CG_SIGNAL_PILOT_";
    const setting = (key: string) => env[prefix + key] ?? "";
    const settings = configuredPrivate({
      databaseId: setting("DATABASE_ID"),
      issuer: setting("ISSUER"),
      readerAudience: setting("READER_AUD"),
      collectorAudience: setting("COLLECTOR_AUD"),
      ownerEmail: setting("OWNER_EMAIL"),
      collectorClientId: setting("COLLECTOR_CLIENT_ID"),
    }, env[peer + "DATABASE_ID"], env.CG_SIGNAL_SHADOW_DATABASE_ID);
    if ([settings.readerAudience, settings.collectorAudience].some(audience =>
      [env[peer + "READER_AUD"], env[peer + "COLLECTOR_AUD"]].includes(audience))) {
      throw new Error("Private pilot and staging cannot share Access applications.");
    }
    const phoneView = setting("PHONE_VIEW") === "1";
    // Snapshot assets are a staging-only, deliberate opt-in. Never bypass the authorizer.
    const snapshot = staging && snapshotRequested;
    const live = staging && nodeProcess.env.CG_SIGNAL_STAGING_GITHUB_RELEASE === "1";
    if ((snapshot || live) && !phoneView) throw new Error("A published feed requires the private phone view.");
    if (live && snapshot) throw new Error("Choose either the reviewed snapshot or the live GitHub release.");
    return {
      worker: {
        name: staging ? "cg-signal-catalog-staging" : "cg-signal-catalog-pilot",
        entrypoint: "./src/private-index.ts",
        compatibilityDate,
        workersDev: true,
        previewUrls: false,
        ...(snapshot ? { assets: { runWorkerFirst: true as const, htmlHandling: "none" as const, notFoundHandling: "none" as const } } : {}),
        env: {
          ...(snapshot ? { MOBILE_SNAPSHOT: bindings.assets() } : {}),
          ...(live ? { LIVE_GITHUB_RELEASE: bindings.text("1") } : {}),
          CATALOG_DB: bindings.d1({ id: settings.databaseId, dev: { remote: false } }),
          ACCESS_ISSUER: bindings.text(settings.issuer),
          ACCESS_READER_AUD: bindings.text(settings.readerAudience),
          ACCESS_COLLECTOR_AUD: bindings.text(settings.collectorAudience),
          ACCESS_OWNER_EMAIL: bindings.text(settings.ownerEmail),
          ACCESS_COLLECTOR_CLIENT_ID: bindings.text(settings.collectorClientId),
          // Keep the deployed text view unless this specific private environment opts in.
          PRIVATE_PHONE_VIEW: bindings.text(phoneView ? "1" : "0"),
        },
      },
    };
  }
  const cloud = mode === "cloud";
  const databaseId = cloud ? cloudDatabaseId : localDatabaseId;
  if (!databaseId || (cloud && databaseId === localDatabaseId)) {
    throw new Error("Cloud mode requires an approved synthetic D1 database ID.");
  }

  return {
    worker: {
      name: "cg-signal-lab",
      entrypoint: "./src/index.ts",
      compatibilityDate,
      workersDev: cloud,
      previewUrls: false,
      env: {
        CATALOG_DB: bindings.d1({
          id: databaseId,
          name: "cg-signal-lab-synthetic",
          dev: { remote: false },
        }),
      },
    },
  };
});

// This config runs under the lab's pinned Node, not inside the Worker.
function configEnv(files: string[]): Record<string, string | undefined> {
  for (const file of files) {
    try {
      nodeProcess.loadEnvFile(file);
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") throw error;
    }
  }
  return nodeProcess.env;
}

function configuredPrivate(settings: PrivateSettings, ...peerIds: (string | undefined)[]): PrivateSettings {
  const databaseId = settings.databaseId.toLowerCase();
  const excluded = [localDatabaseId, localCollectorId, cloudDatabaseId, ...peerIds];
  if (excluded.some(id => id?.toLowerCase() === databaseId) ||
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(databaseId) ||
      !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(settings.issuer) ||
      !settings.readerAudience || !settings.collectorAudience || settings.readerAudience === settings.collectorAudience ||
      !settings.ownerEmail || !settings.collectorClientId) {
    throw new Error("Private deployment requires its own D1 and both Access policies.");
  }
  return { ...settings, databaseId };
}
