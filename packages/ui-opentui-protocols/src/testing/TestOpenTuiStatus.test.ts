import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Option, Scope, Stream } from "effect";
import * as OpenTuiStatus from "../OpenTuiStatus.ts";
import * as TestOpenTuiStatus from "./TestOpenTuiStatus.ts";

// Runs a Subscription as the runtime would, until its Scope closes.
const subscribe = Effect.fn("subscribe")(function* (subscription: {
  readonly stream: Stream.Stream<never, never, OpenTuiStatus.ProgramStatus>;
}) {
  const scope = yield* Scope.make();
  yield* Stream.runDrain(subscription.stream).pipe(Effect.forkIn(scope));
  for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
  return scope;
});

describe("TestOpenTuiStatus", () => {
  it.effect("reports the newest report of an id, and the older one again when it ends", () =>
    Effect.gen(function* () {
      yield* subscribe(OpenTuiStatus.report({ state: "idle", message: "older" }));
      const newer = yield* subscribe(OpenTuiStatus.report({ state: "working", id: "job" }));
      const newest = yield* subscribe(OpenTuiStatus.report({ state: "idle", message: "newer" }));
      assert.deepStrictEqual(
        yield* TestOpenTuiStatus.reported(),
        Option.some({ state: "idle", message: "newer" }),
      );
      assert.deepStrictEqual(
        yield* TestOpenTuiStatus.reported("job"),
        Option.some({ state: "working", id: "job" }),
      );

      yield* Scope.close(newest, Exit.void);
      yield* Scope.close(newer, Exit.void);
      assert.deepStrictEqual(
        yield* TestOpenTuiStatus.reported(),
        Option.some({ state: "idle", message: "older" }),
      );
      assert.deepStrictEqual(yield* TestOpenTuiStatus.reported("job"), Option.none());
    }).pipe(Effect.provide(TestOpenTuiStatus.layer)),
  );
});
