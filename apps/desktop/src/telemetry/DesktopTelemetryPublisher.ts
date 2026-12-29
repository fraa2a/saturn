import {
  DesktopHostTelemetryMessage,
  type DesktopHostTelemetrySnapshot,
  type DesktopTelemetryControlMessage,
  type DesktopTelemetryCancelDesktopUpdate,
  type DesktopTelemetryCommitDesktopUpdate,
  type DesktopTelemetryRequestDesktopUpdate,
  type DesktopUpdateStatusReport,
} from "@t3tools/contracts/resourceTelemetry";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as DesktopRendererHistory from "./DesktopRendererHistory.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";

const encodeMessage = Schema.encodeSync(Schema.fromJsonString(DesktopHostTelemetryMessage));
const textEncoder = new TextEncoder();

export class DesktopTelemetryPublisher extends Context.Service<
  DesktopTelemetryPublisher,
  {
    readonly latest: Effect.Effect<Option.Option<DesktopHostTelemetrySnapshot>>;
    readonly changes: Stream.Stream<DesktopHostTelemetrySnapshot>;
    readonly encoded: Stream.Stream<Uint8Array>;
    readonly handleControlForSource: (
      sourceId: string,
      message: DesktopTelemetryControlMessage,
    ) => Effect.Effect<void>;
    readonly removeControlSource: (sourceId: string) => Effect.Effect<void>;
    readonly publishUpdateReport: (report: DesktopUpdateStatusReport) => Effect.Effect<void>;
    readonly updateRequests: Stream.Stream<DesktopTelemetryRequestDesktopUpdate>;
    readonly updateCommits: Stream.Stream<DesktopTelemetryCommitDesktopUpdate>;
    readonly updateCancellations: Stream.Stream<DesktopTelemetryCancelDesktopUpdate>;
  }
>()("@t3tools/desktop/telemetry/DesktopTelemetryPublisher") {}

/** @public */
export const make = Effect.fn("desktop.telemetryPublisher.make")(function* () {
  const electronApp = yield* ElectronApp.ElectronApp;
  const shell = yield* ElectronShell.ElectronShell;
  const rendererHistory = yield* DesktopRendererHistory.DesktopRendererHistory;
  const shellEnvironment = yield* DesktopShellEnvironment.DesktopShellEnvironment;
  yield* electronApp.whenReady;

  const latestUpdateReport = yield* Ref.make(Option.none<DesktopUpdateStatusReport>());
  const updateReportChanges = yield* PubSub.sliding<DesktopUpdateStatusReport>(16);
  const updateRequestQueue = yield* Queue.unbounded<DesktopTelemetryRequestDesktopUpdate>();
  const updateCommitQueue = yield* Queue.unbounded<DesktopTelemetryCommitDesktopUpdate>();
  const updateCancellationQueue = yield* Queue.unbounded<DesktopTelemetryCancelDesktopUpdate>();

  const handleControlForSource: DesktopTelemetryPublisher["Service"]["handleControlForSource"] = (
    _sourceId,
    message,
  ) => {
    switch (message.type) {
      case "setDiagnosticsDemand":
      case "setHostPowerIntervals":
      case "serverReady":
        return Effect.void;
      case "requestDesktopUpdate":
        return Queue.offer(updateRequestQueue, message).pipe(Effect.asVoid);
      case "commitDesktopUpdate":
        return Queue.offer(updateCommitQueue, message).pipe(Effect.asVoid);
      case "cancelDesktopUpdate":
        return Queue.offer(updateCancellationQueue, message).pipe(Effect.asVoid);
      case "revealItemInFolder":
        return shell.showItemInFolder(message.path);
    }
  };

  const removeControlSource: DesktopTelemetryPublisher["Service"]["removeControlSource"] = () =>
    Effect.void;

  const updateReports = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(updateReportChanges);
      const initial = yield* Ref.get(latestUpdateReport);
      return Stream.concat(
        Option.match(initial, {
          onNone: () => Stream.empty,
          onSome: Stream.make,
        }),
        Stream.fromSubscription(subscription),
      );
    }),
  );

  // Saturn disables host telemetry sampling while preserving update reports and shell events.
  const encoded = Stream.concat(
    Stream.make({
      version: 1,
      type: "desktopTelemetryHello",
      electronPid: process.pid,
    } as const),
    Stream.merge(
      Stream.merge(updateReports, shellEnvironment.updates),
      rendererHistory.mainRendererGone.pipe(
        Stream.map((reason) => ({ version: 1, type: "desktopRendererGone", reason }) as const),
      ),
    ),
  ).pipe(Stream.map((message) => textEncoder.encode(`${encodeMessage(message)}\n`)));

  const publishUpdateReport: DesktopTelemetryPublisher["Service"]["publishUpdateReport"] = (
    report,
  ) =>
    Ref.set(latestUpdateReport, Option.some(report)).pipe(
      Effect.andThen(PubSub.publish(updateReportChanges, report)),
      Effect.asVoid,
    );

  return DesktopTelemetryPublisher.of({
    latest: Effect.succeed(Option.none()),
    changes: Stream.empty,
    encoded,
    handleControlForSource,
    removeControlSource,
    publishUpdateReport,
    updateRequests: Stream.fromQueue(updateRequestQueue),
    updateCommits: Stream.fromQueue(updateCommitQueue),
    updateCancellations: Stream.fromQueue(updateCancellationQueue),
  });
});

export const layer = Layer.effect(DesktopTelemetryPublisher, make());
