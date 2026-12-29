import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HostProcess from "@t3tools/shared/HostProcess";

import type { ServerSettings as Settings } from "@t3tools/contracts/settings";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AnalyticsService from "./AnalyticsService.ts";

interface Harness {
  readonly env?: NodeJS.ProcessEnv;
  readonly settings?: Partial<Pick<Settings, "telemetryTier" | "telemetryTierUpdatedAt">>;
}

/** Runs `program` against the service and returns every request it made. */
const sentBy = <E>(
  program: (
    analytics: AnalyticsService.AnalyticsService["Service"],
  ) => Effect.Effect<void, E, never>,
  { env = {}, settings = {} }: Harness = {},
) =>
  Effect.gen(function* () {
    const requests: Array<HttpClientRequest.HttpClientRequest> = [];
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        requests.push(request);
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
      }),
    );
    yield* Effect.flatMap(AnalyticsService.AnalyticsService, program).pipe(
      Effect.provide(
        AnalyticsService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-telemetry-" }),
              ConfigProvider.layer(
                ConfigProvider.fromUnknown({ T3CODE_TELEMETRY_HOST: "http://localhost" }),
              ),
              Layer.succeed(HostProcess.Environment, env),
              Layer.succeed(HostProcess.Platform, "linux"),
              Layer.succeed(HostProcess.Architecture, "arm64"),
              Layer.succeed(HttpClient.HttpClient, client),
              ManagedPolicy.layerTest(),
              ServerSettings.layerTest(settings),
            ),
          ),
        ),
      ),
    );
    return requests;
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("AnalyticsService", (it) => {
  it.effect("another device's choice only lowers, and loses to a newer choice saved here", () =>
    sentBy(
      (analytics) =>
        Effect.gen(function* () {
          const sync = (tier: "off" | "minimal" | "full", updatedAt: string) =>
            analytics
              .setTier({ tier, updatedAt, source: "fleet_sync" })
              .pipe(Effect.map((status) => status.configuredTier));
          assert.equal(yield* sync("full", "2030-01-01T00:00:00.000Z"), "minimal");
          assert.equal(yield* sync("off", "2026-01-01T00:00:00.000Z"), "minimal");
          assert.equal(yield* sync("off", "2026-06-01T00:00:00.000Z"), "off");
          // A stale choice made for this host cannot raise it again.
          const stale = yield* analytics.setTier({
            tier: "full",
            updatedAt: "2026-03-01T00:00:00.000Z",
            raise: true,
          });
          assert.equal(stale.configuredTier, "off");
          // Nor can a newer write to Minimal that the user did not review as a raise: this host
          // went to Off after that client planned a reduction.
          const newer = { tier: "minimal", updatedAt: "2026-09-01T00:00:00.000Z" } as const;
          assert.equal((yield* analytics.setTier(newer)).configuredTier, "off");
          assert.equal(
            (yield* analytics.setTier({ ...newer, raise: true })).configuredTier,
            "minimal",
          );
          // A stale reduction still lowers this host and keeps the newer saved time, so a raise
          // older than that time stays stale.
          const explicit = (tier: "off" | "full", updatedAt: string) =>
            analytics
              .setTier({ tier, updatedAt, raise: true })
              .pipe(Effect.map((status) => status.configuredTier));
          assert.equal(yield* explicit("off", "2026-01-01T00:00:00.000Z"), "off");
          assert.equal(yield* explicit("full", "2026-03-01T00:00:00.000Z"), "off");
        }),
      { settings: { telemetryTierUpdatedAt: "2026-02-01T00:00:00.000Z" } },
    ),
  );

  it.effect("a lock refuses a saved choice", () =>
    Effect.gen(function* () {
      const requests = yield* sentBy(
        (analytics) =>
          Effect.gen(function* () {
            const error = yield* Effect.flip(analytics.setTier({ tier: "full" }));
            assert.equal(error._tag, "TelemetryLockedError");
            assert.deepInclude(yield* analytics.status, {
              effectiveTier: "off",
              lockedBy: "environment",
              lockDetail: "DO_NOT_TRACK",
            });
            yield* analytics.record("feature.used", { feature: "terminal.open" });
            yield* analytics.flush;
          }),
        { env: { DO_NOT_TRACK: "1" }, settings: { telemetryTier: "full" } },
      );
      assert.deepEqual(requests, []);
    }),
  );
  it.effect("shutdown stops waiting for a telemetry endpoint that never answers", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        AnalyticsService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-telemetry-" }),
              Layer.succeed(HostProcess.Environment, {}),
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make(() => Effect.never),
              ),
              ManagedPolicy.layerTest(),
            ),
          ),
        ),
        scope,
      );
      yield* Effect.flatMap(AnalyticsService.AnalyticsService, (analytics) =>
        analytics.record("feature.used", { feature: "terminal.open" }),
      ).pipe(Effect.provide(context));

      const shutdown = yield* Scope.close(scope, Exit.void).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(shutdown);
    }),
  );
});
