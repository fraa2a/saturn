/**
 * Saturn's PreToolUse hook on a Codex app-server, which runs under every approval policy. Codex
 * runs only trusted hooks, so each thread is opened with trust for this one and nothing else.
 */
import type * as CodexClient from "effect-codex-app-server/client";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as PortScanner from "../../preview/PortScanner.ts";
import { linkNativeThread } from "./hooks.ts";

type Client = CodexClient.CodexAppServerClient["Service"];

const THREAD_OPENERS: ReadonlySet<string> = new Set([
  "thread/start",
  "thread/resume",
  "thread/fork",
]);

const isThreadOpen = Schema.is(Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) }));

/** The `-c` flags that add the hook. TOML literal strings, since the command has no quotes. */
export const codexGuardArgs = (command: string): ReadonlyArray<string> => [
  "-c",
  `hooks.PreToolUse=[{matcher='.*',hooks=[{type='command',command='${command}',commandWindows='${command}',timeout=30,onFailure='block'}]}]`,
];

export function guardCodexClient(client: Client, command: string): Client {
  const trust = (cwd: string) =>
    client.request("hooks/list", { cwds: [cwd] }).pipe(
      Effect.map((response) =>
        Object.fromEntries(
          response.data
            .flatMap((entry) => entry.hooks)
            .filter(
              (hook) =>
                hook.source === "sessionFlags" &&
                hook.handlerType === "command" &&
                hook.command === command,
            )
            .map((hook) => [hook.key, { trusted_hash: hook.currentHash }]),
        ),
      ),
      Effect.tap((state) =>
        Object.keys(state).length > 0
          ? Effect.void
          : Effect.logWarning(
              "Codex did not list Saturn's guard hook: its tool calls go unchecked.",
            ),
      ),
      Effect.catch((cause) =>
        Effect.logWarning("Codex hooks could not be listed: its tool calls go unchecked.", {
          cause,
        }).pipe(Effect.as({})),
      ),
    );

  const open = <A, E, R>(
    params: unknown,
    send: (params: never) => Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> => {
    const { cwd, config } = (params ?? {}) as {
      cwd?: string | null;
      config?: Record<string, unknown> | null;
    };
    return trust(cwd ?? ".").pipe(
      Effect.flatMap((state) =>
        send({ ...(params as object), config: { ...config, "hooks.state": state } } as never),
      ),
      Effect.tap((response) =>
        Effect.sync(() => {
          const threadId = config?.[`shell_environment_policy.set.${PortScanner.AGENT_THREAD_ENV}`];
          if (typeof threadId === "string" && isThreadOpen(response)) {
            linkNativeThread(response.thread.id, threadId);
          }
        }),
      ),
    );
  };

  return {
    ...client,
    request: ((method, params) =>
      THREAD_OPENERS.has(method)
        ? open(params, (next) => client.request(method, next))
        : client.request(method, params)) as Client["request"],
    raw: {
      ...client.raw,
      request: ((method, params) =>
        THREAD_OPENERS.has(method)
          ? open(params, (next) => client.raw.request(method, next))
          : client.raw.request(method, params)) as Client["raw"]["request"],
    },
  };
}
