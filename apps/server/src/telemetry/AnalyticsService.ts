// T3 ingest retains events and deduplicates retries by UUID.
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveTelemetryStatus } from "@t3tools/shared/otelEnvironment";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";
import { scrubErrorTag, scrubModelId } from "@t3tools/shared/telemetryScrub";
import type { ClientOs } from "@t3tools/contracts/baseSchemas";
import {
  sendingTelemetryTier,
  TelemetryLockedError,
  type ServerSetTelemetryTierInput,
  type ServerTelemetryStatus,
} from "@t3tools/contracts/server";
import {
  isTelemetryTierBelow,
  type ServerSettingsError,
  type TelemetryTier,
} from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import { projectEvent } from "./eventProjection.ts";
import { getServerOwners, getTelemetryIdentity, type TelemetryOwner } from "./Identify.ts";

type SendingTier = Exclude<TelemetryTier, "off">;

interface BufferedAnalyticsEvent {
  readonly uuid: string;
  readonly event: string;
  /** The tier the event was collected at. It is sent in a batch that declares this tier. */
  readonly tier: SendingTier;
  readonly properties: Readonly<Record<string, unknown>>;
  readonly capturedAt: string;
  /** Events without an install ID are sent alone and omit the host context. */
  readonly installId: string | null;
}

/**
 * An automatic error report: closed codes and app frames, never a message or a stack. Callers
 * take the frames from the stack with `extractAppStackFrames`.
 */
export interface AnalyticsErrorReport {
  readonly runtime: "server" | "web" | "desktop";
  readonly source: string;
  readonly errorTag: string;
  readonly appFrames?: ReadonlyArray<string> | undefined;
  readonly provider?: string | undefined;
  readonly rawModel?: string | undefined;
}

interface DeliveryState {
  readonly failedBatch: ReadonlyArray<BufferedAnalyticsEvent>;
  readonly batchAttempts: number;
  readonly firstFailedAt: number;
  readonly failures: number;
  readonly retryAt: number;
}

// Retry delays shorter than this still wait for the next background check.
const FLUSH_INTERVAL_MS = 10_000;
// A hung send would hold the flush lock for the next background flush.
const SEND_TIMEOUT = "10 seconds";
// One report per error fingerprint in this window; repeats are counted and sent with the next.
const ERROR_REPORT_WINDOW_MS = 60 * 60_000;
const MAX_ERROR_FINGERPRINTS = 500;
// Quit and restart wait for this flush; events it cannot send in time are dropped.
const SHUTDOWN_FLUSH_TIMEOUT = "1 second";
// A failed batch is tried again until it has failed for this long. Ingest answers 503 when it
// cannot store a batch, and a broken Cloudflare location can take about 5 minutes to fail over.
// The waiting batch holds newer events back; `maxBufferedEvents` bounds them meanwhile.
const MAX_BATCH_RETRY_MS = 30 * 60_000;
const RETRY_BASE_DELAY_MS = 2_000;
// Clients can report any number of owner ids; past this many per observer, new ones
// are not sent. Each observer has its own cap, so client reports never crowd out the
// server's own.
const MAX_RECORDED_OWNERS = 1_000;
const RETRY_MAX_DELAY_MS = 300_000;
// These statuses reject the batch itself; unlike 408/429, retrying cannot help.
const REJECTED_BATCH_STATUSES = new Set([400, 401, 413]);

const IDLE_DELIVERY: DeliveryState = {
  failedBatch: [],
  batchAttempts: 0,
  firstFailedAt: 0,
  failures: 0,
  retryAt: 0,
};

/** `random` is in [0, 1). */
function retryDelayMs(failures: number, random: number): number {
  const ceiling = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (failures - 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

const TelemetryEnvConfig = Config.all({
  ingestHost: Config.String("T3CODE_TELEMETRY_HOST").pipe(
    Config.withDefault("https://ingest.t3.codes"),
  ),
  flushBatchSize: Config.Number("T3CODE_TELEMETRY_FLUSH_BATCH_SIZE").pipe(Config.withDefault(20)),
  maxBufferedEvents: Config.Number("T3CODE_TELEMETRY_MAX_BUFFERED_EVENTS").pipe(
    Config.withDefault(1_000),
  ),
  wslDistroName: Config.String("WSL_DISTRO_NAME").pipe(Config.option),
});

// Users name or import their own distros, so only well-known families are reported.
const WSL_DISTRO_FAMILIES = [
  ["ubuntu", "Ubuntu"],
  ["debian", "Debian"],
  ["kali", "Kali"],
  ["opensuse", "openSUSE"],
  ["suse", "SUSE"],
  ["sles", "SUSE"],
  ["oraclelinux", "OracleLinux"],
  ["almalinux", "AlmaLinux"],
  ["rockylinux", "RockyLinux"],
  ["fedora", "Fedora"],
  ["archlinux", "Arch"],
  ["alpine", "Alpine"],
  ["nixos", "NixOS"],
  ["pengwin", "Pengwin"],
  ["docker-desktop", "docker-desktop"],
] as const;

const wslDistroFamily = (distroName: string): string | undefined => {
  const name = distroName.trim().toLowerCase();
  if (name === "") return undefined;
  return WSL_DISTRO_FAMILIES.find(([prefix]) => name.startsWith(prefix))?.[1] ?? "other";
};

export class AnalyticsService extends Context.Service<
  AnalyticsService,
  {
    /** This host's tier and any lock or pause. */
    readonly status: Effect.Effect<ServerTelemetryStatus>;
    /** Emits the status now and after each change, for clients that show it. */
    readonly statusChanges: Stream.Stream<ServerTelemetryStatus>;

    /**
     * Whether the event was queued to send. False when telemetry is off or the event is not
     * sent at the current tier. Only the fields `eventProjection.ts` lists for the tier are kept.
     */
    readonly record: (
      event: string,
      properties?: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<boolean>;

    /** Queues an `error.reported` at Full, once per fingerprint per hour. */
    readonly recordError: (report: AnalyticsErrorReport) => Effect.Effect<boolean>;

    /**
     * Saves a telemetry choice on this host unless a policy or the environment locks it. Lowering
     * drops what is queued above the new tier. `fleet_sync` can only lower.
     */
    readonly setTier: (
      input: ServerSetTelemetryTierInput,
    ) => Effect.Effect<ServerTelemetryStatus, TelemetryLockedError | ServerSettingsError>;

    readonly flush: Effect.Effect<void>;

    /**
     * Records `install.owner_observed` for each owner of this install that the
     * server read itself or a connecting client reported. Each owner is sent once
     * per server process, so reconnects and repeated reads are free. An opt-out forgets them, so
     * a link counts again only when its owner is observed afresh.
     */
    readonly recordOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void>;

    /**
     * `recordOwners` for owners that stay observed until the scope closes, such as a connected
     * client's. They are observed again when telemetry is turned back on.
     */
    readonly watchOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/telemetry/AnalyticsService") {}

function serverOsFromNodePlatform(platform: string): ClientOs {
  switch (platform) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
    case "android":
      return "Android";
    default:
      return "other";
  }
}

/** @public */
export const make = Effect.gen(function* () {
  const telemetryConfig = yield* TelemetryEnvConfig;
  // Desktop shell discovery updates this record in place, so it is read again for each status.
  const hostEnvironment = yield* HostProcess.Environment;
  // A managed policy can switch analytics off over the environment, never on.
  const deniedByPolicy = ManagedPolicy.deniedBy(yield* ManagedPolicy.ManagedPolicy, "telemetry");
  const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  // A saved choice that cannot be read never turns telemetry on.
  const readSavedTier = Option.match(settings, {
    onNone: () => Effect.succeed<TelemetryTier | undefined>(undefined),
    onSome: (service) =>
      service.getSettings.pipe(
        Effect.map((saved): TelemetryTier | undefined => saved.telemetryTier),
        Effect.orElseSucceed((): TelemetryTier => "off"),
      ),
  });
  const resolveStatus = (configuredTier: TelemetryTier | undefined): ServerTelemetryStatus => {
    const status = resolveTelemetryStatus({ env: hostEnvironment, configuredTier, deniedByPolicy });
    // A cached PATH does not establish consent from the current login shell.
    return hostEnvironment.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING === "1" &&
      status.effectiveTier !== "off"
      ? { ...status, paused: true }
      : status;
  };
  const statusRef = yield* SubscriptionRef.make(resolveStatus(yield* readSavedTier));
  const httpClient = yield* HttpClient.HttpClient;
  const serverConfig = yield* ServerConfig.ServerConfig;
  // A disabled or paused host has no reason to read or create an install ID.
  const identityServices = yield* Effect.context<Effect.Services<typeof getTelemetryIdentity>>();
  const identity = yield* Effect.cached(
    getTelemetryIdentity.pipe(Effect.provide(identityServices)),
  );
  const crypto = yield* SecureRandom.SecureRandom;
  const bufferRef = yield* Ref.make<ReadonlyArray<BufferedAnalyticsEvent>>([]);
  const deliveryRef = yield* Ref.make<DeliveryState>(IDLE_DELIVERY);
  const recordedOwnersRef = yield* Ref.make<
    Readonly<Record<"server" | "client", ReadonlySet<string>>>
  >({ server: new Set(), client: new Set() });
  const errorReportsRef = yield* Ref.make<
    ReadonlyMap<string, { readonly sentAt: number; readonly suppressed: number }>
  >(new Map());
  // The background flush and the shutdown flush must not send the same batch at once.
  const flushLock = yield* Semaphore.make(1);
  // One tier write at a time, so an older fleet sync cannot land after a newer opt-out.
  const setTierLock = yield* Semaphore.make(1);
  const hostPlatform = yield* HostProcess.Platform;
  const hostArchitecture = yield* HostProcess.Architecture;
  const wslDistro = Option.getOrUndefined(
    Option.flatMapNullishOr(telemetryConfig.wslDistroName, wslDistroFamily),
  );
  const releaseContext = {
    appVersion: packageJson.version,
    channel: ServerConfig.telemetryChannel,
  };
  const hostContext = {
    ...releaseContext,
    platform: hostPlatform,
    os: serverOsFromNodePlatform(hostPlatform),
    arch: hostArchitecture,
    ...(wslDistro === undefined ? {} : { wslDistro }),
    serverMode: serverConfig.mode,
    clientType: serverConfig.mode === "desktop" ? "desktop-app" : "cli-web-client",
  };

  /** What `events` may still send at `tier`: Full events lose their Full fields at Minimal. */
  const fitToTier = (
    events: ReadonlyArray<BufferedAnalyticsEvent>,
    tier: TelemetryTier,
  ): ReadonlyArray<BufferedAnalyticsEvent> => {
    if (tier === "off") return [];
    if (tier === "full") return events;
    return events.flatMap((event) => {
      if (event.tier === "minimal") return [event];
      const projected = projectEvent("minimal", event.event, event.properties);
      return projected === undefined
        ? []
        : [{ ...event, tier: "minimal" as const, properties: projected.properties }];
    });
  };

  // Counts the reductions so far. Work that began before one, such as a send still waiting for
  // its answer or an event being written, compares its count afterwards and is dropped when it
  // changed. A tier that is back by then does not bring the work back.
  const revoked = { all: 0, full: 0 };
  const revokedSince = (before: typeof revoked, tier: SendingTier) =>
    revoked.all !== before.all || (tier === "full" && revoked.full !== before.full);
  // Owners that stay observed, such as a connected client's. Set below.
  let observeOwnersAgain: Effect.Effect<void> = Effect.void;

  /**
   * Resolves the status again, with a new saved tier when one is given, and drops what a lower
   * tier no longer allows: queued events, the batch waiting for a retry, and at `off` the
   * owners already linked.
   */
  const applyStatus = Effect.fnUntraced(function* (configuredTier?: TelemetryTier) {
    const previous = yield* SubscriptionRef.get(statusRef);
    const status = resolveStatus(configuredTier ?? previous.configuredTier);
    const tier = sendingTelemetryTier(status);
    const resumed = sendingTelemetryTier(previous) === "off" && tier !== "off";
    if (isTelemetryTierBelow(tier, sendingTelemetryTier(previous))) {
      revoked.full += 1;
      if (tier === "off") revoked.all += 1;
      yield* Ref.update(bufferRef, (events) => fitToTier(events, tier));
      // Repeat counts from before the reduction never ride on a later opt-in.
      yield* Ref.set(errorReportsRef, new Map());
      yield* Ref.update(deliveryRef, (delivery) => {
        const failedBatch = fitToTier(delivery.failedBatch, tier);
        return failedBatch.length === 0 ? IDLE_DELIVERY : { ...delivery, failedBatch };
      });
      if (tier === "off") {
        yield* Ref.set(recordedOwnersRef, { server: new Set<string>(), client: new Set<string>() });
      }
    }
    if (
      status.effectiveTier !== previous.effectiveTier ||
      status.configuredTier !== previous.configuredTier ||
      status.paused !== previous.paused ||
      status.lockedBy !== previous.lockedBy ||
      status.lockDetail !== previous.lockDetail
    ) {
      yield* SubscriptionRef.set(statusRef, status);
    }
    // After the new status is set, so the observations are recorded at it.
    if (resumed) yield* observeOwnersAgain;
    // The level can drop while the owners are read, so the caller gets the status as it is now.
    return yield* SubscriptionRef.get(statusRef);
  });
  const syncStatus = applyStatus();
  const sendingTier = Effect.map(syncStatus, sendingTelemetryTier);

  // A queued settings push can be older than a level set since, so each push reads the saved
  // level again under the lock. One read after subscribing covers a change made before it.
  const applySavedTier = setTierLock.withPermit(Effect.flatMap(readSavedTier, applyStatus));
  if (Option.isSome(settings)) {
    const changes = yield* settings.value.subscribeChanges;
    yield* applySavedTier;
    yield* Stream.runForEach(changes, () => applySavedTier).pipe(Effect.forkScoped);
  }

  // External T3 product telemetry publishing is disabled in Saturn.
  const postEvents = (_tier: SendingTier, _events: ReadonlyArray<BufferedAnalyticsEvent>) =>
    Effect.void;

  // Back off even after dropping rejected batches so a bad payload cannot drain the queue in a tight loop.
  const flush: AnalyticsService["Service"]["flush"] = Effect.void;

  const record: AnalyticsService["Service"]["record"] = Effect.fn("AnalyticsService.record")(
    function* (_event, _properties) {
      return false;
    },
  );

  const recordError: AnalyticsService["Service"]["recordError"] = Effect.fn(
    "AnalyticsService.recordError",
  )(function* (_report) {
    return false;
  });

  const setTier: AnalyticsService["Service"]["setTier"] = Effect.fn("AnalyticsService.setTier")(
    function* (input) {
      const before = yield* syncStatus;
      if (before.lockedBy !== undefined) {
        return yield* new TelemetryLockedError({
          lockedBy: before.lockedBy,
          ...(before.lockDetail === undefined ? {} : { lockDetail: before.lockDetail }),
          effectiveTier: before.effectiveTier,
        });
      }
      const saved = Option.isSome(settings) ? yield* settings.value.getSettings : undefined;
      const fleetSync = input.source === "fleet_sync";
      // A choice older than the one saved here is stale. Device clocks differ, so a tie or an
      // unreadable time is not stale, and a stale choice made on this host can still lower.
      const given = input.updatedAt ?? DateTime.formatIso(yield* DateTime.now);
      const stale = Date.parse(given) < Date.parse(saved?.telemetryTierUpdatedAt ?? "");
      // The saved level can be newer than the status: a settings push may still be queued.
      const current = saved?.telemetryTier ?? before.configuredTier;
      const lowers = isTelemetryTierBelow(input.tier, current);
      // Another device's choice only lowers, and only when it has the time the user made it: a
      // default is not a choice. Any write raises only when the user reviewed this host for it,
      // so a reduction that arrives after a lower choice cannot undo that choice.
      const timed = Number.isFinite(Date.parse(input.updatedAt ?? ""));
      const raises = isTelemetryTierBelow(current, input.tier);
      if (fleetSync ? stale || !lowers || !timed : raises && (stale || input.raise !== true)) {
        return before;
      }
      // The saved time never moves back, so a raise older than it stays stale. A stale reduction
      // and one with no time on a host whose clock is behind both keep the saved time.
      const savedAt = saved?.telemetryTierUpdatedAt;
      const updatedAt =
        savedAt != null && Date.parse(given) < Date.parse(savedAt) ? savedAt : given;
      if (Option.isSome(settings)) {
        yield* settings.value.updateSettings({
          telemetryTier: input.tier,
          telemetryTierUpdatedAt: updatedAt,
        });
      }
      return yield* applyStatus(input.tier);
    },
    setTierLock.withPermit,
  );

  const recordOwners: AnalyticsService["Service"]["recordOwners"] = (_owners, _observedBy) =>
    Effect.void;

  const watchOwners: AnalyticsService["Service"]["watchOwners"] = (_owners, _observedBy) =>
    Effect.void;

  void postEvents;
  void httpClient;
  void identity;
  void crypto;
  void flushLock;
  void hostContext;
  void releaseContext;
  void retryDelayMs;
  void REJECTED_BATCH_STATUSES;
  void MAX_BATCH_RETRY_MS;
  void MAX_RECORDED_OWNERS;
  void ERROR_REPORT_WINDOW_MS;
  void MAX_ERROR_FINGERPRINTS;
  void FLUSH_INTERVAL_MS;
  void SEND_TIMEOUT;
  void SHUTDOWN_FLUSH_TIMEOUT;
  void hashTelemetryId;
  void scrubErrorTag;
  void scrubModelId;
  void Clock;
  void Exit;
  void Random;
  void HttpClientRequest;
  void HttpClientResponse;
  void ServerSecretStore;
  void getServerOwners;

  return AnalyticsService.of({
    status: syncStatus,
    statusChanges: SubscriptionRef.changes(statusRef),
    record,
    recordError,
    setTier,
    flush,
    recordOwners,
    watchOwners,
  });
});

export const layer = Layer.effect(AnalyticsService, make);
