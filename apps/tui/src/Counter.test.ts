import { CounterMessage, countUpSteps } from "@app/domain/Counter";
import { TestOpenTuiResume, TestOpenTuiStatus } from "@app/ui-opentui-protocols/testing";
import { TestHost } from "effect/ui/testing";
import { TestOpenTuiEvents } from "@effect/ui-opentui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { Counter, CounterResume } from "./Counter.ts";

// The FFI-free host, the OpenTUI fakes, a resume that starts with `resumed`, and a status.
const provideTest = (...resumed: ReadonlyArray<TestOpenTuiResume.Resumed>) =>
  Effect.provide(
    Layer.mergeAll(
      TestHost.layer(),
      TestOpenTuiEvents.layer,
      TestOpenTuiResume.layer(...resumed),
      TestOpenTuiStatus.layer,
    ),
  );

describe("Counter", () => {
  it.effect("comes back at the count it reported", () =>
    Effect.gen(function* () {
      // A fresh run: click + three times, and it reports 3.
      const reported = yield* Effect.gen(function* () {
        const root = yield* TestHost.mount(Counter, CounterResume.restore({}));
        root.send(CounterMessage.ClickedIncrement());
        root.send(CounterMessage.ClickedIncrement());
        root.send(CounterMessage.ClickedIncrement());
        yield* TestHost.settle;
        assert.strictEqual(root.model()?.count, 3);
        return yield* TestOpenTuiResume.reported(CounterResume);
      }).pipe(Effect.scoped, provideTest());
      assert.deepStrictEqual(reported, Option.some({ initialCount: 3 }));

      // The terminal restarts and resumes a new run with what the first one reported.
      yield* Effect.gen(function* () {
        const root = yield* TestHost.mount(Counter, CounterResume.restore({}));
        yield* TestHost.settle;
        assert.strictEqual(root.model()?.count, 3);
      }).pipe(
        Effect.scoped,
        provideTest(TestOpenTuiResume.resumed(CounterResume, Option.getOrThrow(reported))),
      );
    }),
  );

  it.effect("reports working while it counts up, then done", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Counter, {});
      yield* TestHost.settle;
      assert.deepStrictEqual(
        yield* TestOpenTuiStatus.reported(),
        Option.some({ state: "idle", app: "effect-ui-counter", message: "Count is 0" }),
      );

      // The ticks are the domain's; sending them by hand keeps the test off the clock.
      root.send(CounterMessage.ClickedCountUp());
      root.send(CounterMessage.Ticked());
      yield* TestHost.settle;
      assert.deepStrictEqual(
        yield* TestOpenTuiStatus.reported(),
        Option.some({
          state: "working",
          progress: 10,
          app: "effect-ui-counter",
          message: `Counting up to ${countUpSteps}`,
        }),
      );

      for (let tick = 1; tick < countUpSteps; tick++) root.send(CounterMessage.Ticked());
      yield* TestHost.settle;
      assert.deepStrictEqual(
        yield* TestOpenTuiStatus.reported(),
        Option.some({
          state: "done",
          app: "effect-ui-counter",
          message: `Counted up to ${countUpSteps}`,
        }),
      );
    }).pipe(Effect.scoped, provideTest()),
  );
});
