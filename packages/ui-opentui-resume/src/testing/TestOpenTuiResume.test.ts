import { UiSchema } from "@effect/ui";
import { TestHost } from "@effect/ui/testing";
import { OpenTui } from "@effect/ui-opentui";
import { TestOpenTuiEvents } from "@effect/ui-opentui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema } from "effect";
import * as OpenTuiResume from "../OpenTuiResume.ts";
import * as TestOpenTuiResume from "./TestOpenTuiResume.ts";

const CounterProps = Schema.Struct({ initialCount: Schema.optionalKey(Schema.Number) });
const CounterResume = OpenTuiResume.make("counter", CounterProps);

const CounterMessage = UiSchema.TaggedEnum({ ClickedIncrement: {}, ClickedStop: {} });

// A counter that resumes at its count, and stops asking once the user stops it.
const Counter = OpenTui.component({
  name: "Counter",
  props: CounterProps,
  model: Schema.Struct({ count: Schema.Number, stopped: Schema.Boolean }),
  message: CounterMessage,
}).make({
  init: ($) => ({ count: $.props.initialCount ?? 0, stopped: false }),
  update: {
    ClickedIncrement: ($) => $.evolve({ count: (count) => count + 1 }),
    ClickedStop: ($) => $.evolve({ stopped: true }),
  },
  subscriptions: ({ model }) => [
    !model.stopped && CounterResume.report({ initialCount: model.count }),
  ],
  view: (h, model) => h.text(String(model.count)),
});

// The FFI-free host, the OpenTUI fakes, and a resume that starts with `resumed`.
const provideTest = (...resumed: ReadonlyArray<TestOpenTuiResume.Resumed>) =>
  Effect.provide(
    Layer.mergeAll(TestHost.layer(), TestOpenTuiEvents.layer, TestOpenTuiResume.layer(...resumed)),
  );

describe("TestOpenTuiResume", () => {
  it.effect("starts fresh, then reports each new value", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Counter, CounterResume.restore({}));
      yield* TestHost.settle;
      assert.strictEqual(root.model()?.count, 0);
      assert.deepStrictEqual(
        yield* TestOpenTuiResume.reported(CounterResume),
        Option.some({ initialCount: 0 }),
      );

      root.send(CounterMessage.ClickedIncrement());
      yield* TestHost.settle;
      assert.deepStrictEqual(
        yield* TestOpenTuiResume.reported(CounterResume),
        Option.some({ initialCount: 1 }),
      );

      root.send(CounterMessage.ClickedStop());
      yield* TestHost.settle;
      assert.deepStrictEqual(yield* TestOpenTuiResume.reported(CounterResume), Option.none());
    }).pipe(provideTest()),
  );

  it.effect("restores the value a resumed run starts with", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Counter, CounterResume.restore({}));
      yield* TestHost.settle;
      assert.strictEqual(root.model()?.count, -3);
      assert.strictEqual(root.text(), "-3");
    }).pipe(provideTest(TestOpenTuiResume.resumed(CounterResume, { initialCount: -3 }))),
  );
});
