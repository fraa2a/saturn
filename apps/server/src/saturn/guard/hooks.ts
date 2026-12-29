// oxlint-disable effecttsgo/node-builtin-import -- a per-process secret made when the module loads.
/**
 * The guard for providers that run hooks as commands (Codex, Antigravity): the command is curl,
 * which posts the hook's stdin to this server and prints the answer.
 */
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as NetAddress from "effect/net/NetAddress";

import { guardToolCall } from "./guard.ts";

export type GuardHookProvider = "codex" | "antigravity";

const secret = NodeCrypto.randomBytes(24).toString("hex");
let server: { readonly host: string; readonly port: number } | undefined;

/** Codex conversation ids, to the Saturn thread each one serves. */
const nativeThreads = new Map<string, string>();

export const linkNativeThread = (nativeThreadId: string, threadId: string) => {
  nativeThreads.set(nativeThreadId, threadId);
};

/** A thread id as a URL path segment that no shell reads as anything else. */
export const guardThreadSegment = (threadId: string) => Buffer.from(threadId).toString("base64url");

/**
 * The hook command, or undefined before the server listens. No quotes: it passes through TOML,
 * JSON, cmd, PowerShell and POSIX shells alike.
 */
export function guardHookCommand(
  provider: GuardHookProvider,
  segment: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (!server) return undefined;
  const curl = platform === "win32" ? "curl.exe" : "curl";
  return (
    `${curl} -sS --fail --noproxy ${server.host} --max-time 20 -H Expect: -X POST -T - ` +
    `http://${server.host}:${server.port}/api/saturn/guard/${secret}/${provider}/${segment}`
  );
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** Answers one PreToolUse event in the provider's format; `{}` leaves its own permissions alone. */
export async function answerGuardHook(
  provider: GuardHookProvider,
  threadId: string,
  event: unknown,
): Promise<Record<string, unknown>> {
  const body = record(event);
  const toolCall = record(body.toolCall);
  const native = provider === "codex" ? (text(body.session_id) ?? "") : "";
  const reason = await guardToolCall({
    threadId: nativeThreads.get(native) ?? threadId,
    cwd: text(body.cwd),
    toolName: text(provider === "codex" ? body.tool_name : toolCall.name) ?? "",
    toolInput: provider === "codex" ? body.tool_input : toolCall.args,
  });
  if (reason === undefined) return {};
  return provider === "codex"
    ? {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      }
    : { decision: "deny", reason };
}

export const layerGuardHooks = Layer.unwrap(
  Effect.gen(function* () {
    const { address } = yield* HttpServer.HttpServer;
    if (NetAddress.isInetAddress(address)) {
      server = {
        host: NetAddress.isUnspecified(address.address)
          ? "127.0.0.1"
          : NetAddress.formatUrlHostString(NetAddress.formatIp(address.address)),
        port: address.port,
      };
    }
    return HttpRouter.add(
      "POST",
      "/api/saturn/guard/:secret/:provider/:thread",
      Effect.gen(function* () {
        const params = yield* HttpRouter.params;
        const provider = params.provider;
        if (params.secret !== secret || (provider !== "codex" && provider !== "antigravity")) {
          return HttpServerResponse.empty({ status: 404 });
        }
        const request = yield* HttpServerRequest.HttpServerRequest;
        const event = yield* request.json;
        const threadId = Buffer.from(params.thread ?? "", "base64url").toString();
        const answer = yield* Effect.promise(() => answerGuardHook(provider, threadId, event));
        return yield* HttpServerResponse.json(answer);
        // A request the guard cannot read fails, which `curl --fail` turns into a hook failure.
      }).pipe(Effect.orDie),
    );
  }),
);
