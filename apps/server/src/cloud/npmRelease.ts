import {
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  type ServerNpmRelease,
} from "@t3tools/contracts/server";
import {
  CLI_RELEASE_MANIFEST_FILE,
  CLI_RELEASES_PAGE_URL,
  cliReleaseAssetUrl,
  cliReleaseIndexPageUrl,
  newestCliReleaseVersion,
  npmReleaseDatabaseMigration,
} from "@t3tools/shared/cliRelease";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";

const Manifest = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)),
  t3code: Schema.optionalKey(Schema.Unknown),
});
const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest));
const decodeReleaseIndex = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({ tag_name: Schema.String, draft: Schema.optionalKey(Schema.Boolean) }),
    ),
  ),
);
const decodeInput = Schema.decodeUnknownEffect(ServerNpmReleaseInput);

// Nightlies are frequent, so the newest one sits on the first pages.
const RELEASE_INDEX_MAX_PAGES = 10;

/**
 * The launcher manifest of a release, read from the Saturn GitHub releases. The name is the wire
 * method's: releases are not published to npm.
 */
export class NpmRelease extends Context.Service<
  NpmRelease,
  {
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("t3/cloud/npmRelease") {}

export const make = Effect.fn("NpmRelease.make")(function* () {
  const http = yield* HttpClient.HttpClient;

  const fetchText = Effect.fn("NpmRelease.fetchText")(function* (url: string) {
    const unreachable = new ServerNpmReleaseError({ reason: "GitHub could not be reached." });
    return yield* Effect.gen(function* () {
      const response = yield* http.get(url);
      if (response.status === 404) return Option.none<string>();
      if (response.status < 200 || response.status >= 300) return yield* unreachable;
      return Option.some(yield* response.text);
    }).pipe(
      Effect.timeout(Duration.seconds(15)),
      Effect.mapError(() => unreachable),
    );
  });

  const invalid = new ServerNpmReleaseError({
    reason: "GitHub returned invalid release metadata.",
  });

  const newestNightly = Effect.gen(function* () {
    for (let page = 1; page <= RELEASE_INDEX_MAX_PAGES; page += 1) {
      const body = yield* fetchText(cliReleaseIndexPageUrl(page));
      if (Option.isNone(body)) return undefined;
      const releases = Option.getOrUndefined(decodeReleaseIndex(body.value));
      if (releases === undefined) return yield* invalid;
      const version = newestCliReleaseVersion(releases, "nightly");
      if (version !== undefined || releases.length === 0) return version;
    }
    return undefined;
  });

  const cache = yield* Cache.makeWith(
    Effect.fn("NpmRelease.lookup")(function* (spec: string) {
      let url = `${CLI_RELEASES_PAGE_URL}/latest/download/${CLI_RELEASE_MANIFEST_FILE}`;
      if (spec !== "latest") {
        const version = spec === "nightly" ? yield* newestNightly : spec;
        if (version === undefined) return null;
        url = cliReleaseAssetUrl(version, CLI_RELEASE_MANIFEST_FILE);
      }
      const body = yield* fetchText(url);
      if (Option.isNone(body)) return null;
      const manifest = Option.getOrUndefined(decodeManifest(body.value));
      if (!manifest || (spec !== "latest" && spec !== "nightly" && manifest.version !== spec)) {
        return yield* invalid;
      }
      const databaseMigration = npmReleaseDatabaseMigration(manifest);
      return {
        version: manifest.version,
        ...(databaseMigration === undefined ? {} : { databaseMigration }),
      };
    }),
    {
      capacity: 32,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero),
    },
  );

  return NpmRelease.of({
    get: Effect.fn("NpmRelease.get")(function* (input) {
      const { spec } = yield* decodeInput(input).pipe(
        Effect.mapError(
          // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the reason already names the invalid input
          () => new ServerNpmReleaseError({ reason: "Invalid release version or track." }),
        ),
      );
      return yield* Cache.get(cache, spec);
    }),
  });
});

export const layer = Layer.effect(NpmRelease, make());
