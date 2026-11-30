import { Component } from "@effect/ui";
import { Story } from "@effect/ui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { CounterMessage, CounterSpec, init, update } from "./Counter.ts";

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

  it.effect("starts from initialCount", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(Counter, { initialCount: 7 });
      assert.strictEqual(story.model.count, 7);
    }),
  );
});
