import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

import * as NpmRelease from "./npmRelease.ts";

const nightly = "0.1.5-nightly.20261030.1";
const releases = "https://github.com/fraa2a/saturn/releases";

const makeService = (respond: (url: string) => Response, urls: string[] = []) =>
  NpmRelease.make().pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        urls.push(request.url);
        return Effect.succeed(HttpClientResponse.fromWeb(request, respond(request.url)));
      }),
    ),
  );

it.effect("reads manifests from the Saturn GitHub releases and caches them", () =>
  Effect.gen(function* () {
    const urls: string[] = [];
    const service = yield* makeService((url) => {
      if (url.startsWith("https://api.github.com/repos/fraa2a/saturn/releases")) {
        return new Response(JSON.stringify([{ tag_name: `saturn-v${nightly}` }]));
      }
      if (url === `${releases}/latest/download/saturn-package.json`) {
        return new Response(JSON.stringify({ version: "1.0.0" }));
      }
      return url === `${releases}/download/saturn-v${nightly}/saturn-package.json`
        ? new Response(JSON.stringify({ version: nightly, t3code: { databaseMigration: 42 } }))
        : new Response("", { status: 404 });
    }, urls);
    expect(yield* service.get({ spec: "latest" })).toEqual({ version: "1.0.0" });
    expect(yield* service.get({ spec: "nightly" })).toEqual({
      version: nightly,
      databaseMigration: 42,
    });
    expect(yield* service.get({ spec: "9.9.9" })).toBeNull();
    const fetched = urls.length;
    expect(yield* service.get({ spec: "latest" })).toEqual({ version: "1.0.0" });
    expect(urls).toHaveLength(fetched);
  }),
);

it.effect("reports an unreachable GitHub and retries instead of caching the failure", () =>
  Effect.gen(function* () {
    let calls = 0;
    const service = yield* makeService(() => {
      calls += 1;
      return calls === 1
        ? new Response("", { status: 500 })
        : new Response(JSON.stringify({ version: "1.0.0" }));
    });
    const first = yield* service.get({ spec: "latest" }).pipe(Effect.result);
    expect(Result.isFailure(first)).toBe(true);
    expect(yield* service.get({ spec: "latest" })).toEqual({ version: "1.0.0" });
  }),
);

it.effect("times out a stalled download", () =>
  Effect.gen(function* () {
    const service = yield* makeService(() => new Response(new ReadableStream()));
    const stalled = yield* service.get({ spec: "latest" }).pipe(Effect.result, Effect.forkChild);
    yield* TestClock.adjust("15 seconds");
    expect(Result.isFailure(yield* Fiber.join(stalled))).toBe(true);
  }),
);
