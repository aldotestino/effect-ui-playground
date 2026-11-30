import { CounterMessage } from "@app/domain/Counter";
import { TestOpenTuiResume } from "@app/ui-opentui-resume/testing";
import { TestHost } from "@effect/ui/testing";
import { TestOpenTuiEvents } from "@effect/ui-opentui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { Counter, CounterResume } from "./Counter.ts";

// The FFI-free host, the OpenTUI fakes, and a resume that starts with `resumed`.
const provideTest = (...resumed: ReadonlyArray<TestOpenTuiResume.Resumed>) =>
  Effect.provide(
    Layer.mergeAll(TestHost.layer(), TestOpenTuiEvents.layer, TestOpenTuiResume.layer(...resumed)),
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
});
