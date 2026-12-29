/**
 * Saturn's PreToolUse hook in Saturn's own Antigravity profile (`agy --gemini-dir`); the user's
 * ~/.gemini is left alone. One hooks.json serves every thread, which each agy names in its
 * environment.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { guardHookCommand, guardThreadSegment } from "./hooks.ts";

const THREAD_VARIABLE = "SATURN_GUARD_THREAD";

const HooksFile = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeHooks = Schema.decodeUnknownEffect(HooksFile);
const encodeHooks = Schema.encodeEffect(HooksFile);

/** What `agy` needs in its environment for the hook to say which thread it serves. */
export const antigravityGuardEnvironment = (threadId: string | undefined): NodeJS.ProcessEnv => ({
  [THREAD_VARIABLE]: threadId === undefined ? "none" : guardThreadSegment(threadId),
});

export const writeAntigravityGuardHooks = Effect.fn("SaturnGuard.writeAntigravityHooks")(
  function* (profileDirectory: string, platform: NodeJS.Platform) {
    const variable = platform === "win32" ? `%${THREAD_VARIABLE}%` : `$${THREAD_VARIABLE}`;
    const command = guardHookCommand("antigravity", variable, platform);
    if (command === undefined) return;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.join(profileDirectory, "config");
    const file = path.join(directory, "hooks.json");
    const current = yield* fileSystem.readFileString(file).pipe(
      Effect.flatMap(decodeHooks),
      Effect.orElseSucceed(() => ({})),
    );
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    yield* fileSystem.writeFileString(
      file,
      yield* encodeHooks({
        ...current,
        "saturn-guard": {
          PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command, timeout: 30 }] }],
        },
      }),
    );
  },
  Effect.catch((cause) =>
    Effect.logWarning("Antigravity guard hook not written: its tool calls go unchecked.", {
      cause,
    }),
  ),
);
