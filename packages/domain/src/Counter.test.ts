import { Component } from "effect/ui";
import { Story } from "effect/ui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  CounterMessage,
  CounterSpec,
  countUpProgress,
  countUpSteps,
  init,
  update,
} from "./Counter.ts";

// A Story never renders, so a placeholder view is enough to test the shared logic once.
const Counter = Component.define(CounterSpec).make({ init, update, view: (h) => h.el("div") });

describe("Counter", () => {
  it.effect("increments, decrements past zero, and resets", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(Counter, {});
      assert.strictEqual(story.model.count, 0);

      story.send(CounterMessage.ClickedIncrement());
      assert.strictEqual(story.model.count, 1);

      story.send(CounterMessage.ClickedDecrement()).send(CounterMessage.ClickedDecrement());
      assert.strictEqual(story.model.count, -1);

      story.send(CounterMessage.ClickedReset());
      assert.strictEqual(story.model.count, 0);
    }),
  );

  it.effect("counts up one step per tick, and finishes at the target", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(Counter, { initialCount: 5 });
      story.send(CounterMessage.ClickedCountUp());
      assert.deepStrictEqual(story.model.task, {
        _tag: "CountingUp",
        from: 5,
        to: 5 + countUpSteps,
      });
      assert.strictEqual(countUpProgress(story.model), 0);

      story.send(CounterMessage.Ticked()).send(CounterMessage.Ticked());
      assert.strictEqual(story.model.count, 7);
      assert.strictEqual(countUpProgress(story.model), 20);

      for (let tick = 2; tick < countUpSteps; tick++) story.send(CounterMessage.Ticked());
      assert.strictEqual(story.model.count, 15);
      assert.deepStrictEqual(story.model.task, { _tag: "CountedUp", to: 15 });

      // Ticks after the end change nothing.
      story.send(CounterMessage.Ticked());
      assert.strictEqual(story.model.count, 15);
    }),
  );

  it.effect("cancels a count up on any other click", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(Counter, {});
      story.send(CounterMessage.ClickedCountUp()).send(CounterMessage.Ticked());
      story.send(CounterMessage.ClickedIncrement());
      assert.strictEqual(story.model.count, 2);
      assert.deepStrictEqual(story.model.task, { _tag: "Idle" });
    }),
  );

  it.effect("starts from initialCount", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(Counter, { initialCount: 7 });
      assert.strictEqual(story.model.count, 7);
    }),
  );
});
