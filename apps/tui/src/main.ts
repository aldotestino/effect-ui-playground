import { NodeRuntime, NodeServices } from "@effect/platform-node";
import * as DevToolsHeadless from "@effect/ui-devtools/DevToolsHeadless";
import * as ProgramResumeOpenTui from "@app/program-resume/ProgramResumeOpenTui";
import { Effect, Layer } from "effect";
import { Counter, CounterResume } from "./Counter.ts";

// Starts from the props a resumed run reported, or from none.
// DevToolsHeadless sends the message log to the DevTools server on 127.0.0.1:4774, which
// `pnpm web` or `pnpm devtools` starts, so the same MCP server sees this session too.
ProgramResumeOpenTui.run(Counter, CounterResume.restore({})).pipe(
  Effect.provide(Layer.mergeAll(DevToolsHeadless.layer(), NodeServices.layer)),
  NodeRuntime.runMain,
);
