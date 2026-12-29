import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation, selfInvocationArgs } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const encodeArgv = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

/**
 * Marks every process this server starts, so a tool in an agent's shell (AgentMesh) delegates
 * through this install. `saturn` on PATH may belong to another app. Run the argv with
 * `ELECTRON_RUN_AS_NODE=1`, and pass the home as `--base-dir`.
 */
export const publishAgentHostEnvironment = Effect.fn("saturn.publishAgentHostEnvironment")(
  function* (baseDir: string) {
    const invocation = yield* resolveSelfInvocation();
    const env = yield* HostProcess.Environment;
    env.SATURN_HOST_CLI = encodeArgv([invocation.command, ...selfInvocationArgs(invocation, [])]);
    env.SATURN_HOST_HOME = baseDir;
    // The server is no thread: one inherited from whatever launched it would mislead them.
    delete env.T3CODE_THREAD_ID;
  },
);
