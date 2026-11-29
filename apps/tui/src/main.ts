import { NodeRuntime } from "@effect/platform-node";
import * as DevToolsHeadless from "@effect/ui-devtools/DevToolsHeadless";
import { OpenTuiHost } from "@effect/ui-opentui";
import { Effect } from "effect";
import { Counter } from "./Counter.ts";

// Sends the message log to the DevTools server on 127.0.0.1:4774, which
// `pnpm web` or `pnpm devtools` starts, so the same MCP server sees this session too.
OpenTuiHost.run(Counter, {}).pipe(Effect.provide(DevToolsHeadless.layer()), NodeRuntime.runMain);
