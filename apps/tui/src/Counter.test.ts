import { TestOpenTuiResume } from "@app/ui-opentui-resume/testing";
import { TestHost } from "@effect/ui/testing";
import { TestOpenTuiEvents } from "@effect/ui-opentui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Counter, CounterResume } from "./Counter.ts";

describe("Counter", () => {
  it.effect("comes back at -3", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Counter, CounterResume.restore({}));
      yield* TestHost.settle;
      assert.strictEqual(root.model()?.count, -3);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestHost.layer(),
          TestOpenTuiEvents.layer,
          TestOpenTuiResume.layer(TestOpenTuiResume.resumed(CounterResume, { initialCount: -3 })),
        ),
      ),
    ),
  );
});
