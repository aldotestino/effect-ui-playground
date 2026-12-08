/**
 * The Counter's logic, shared by every host: its Schemas, `init` and
 * `update`. Each app finishes it with its own view:
 *
 *   Html.component(CounterSpec).make({ init, update, view })    // apps/web
 *   OpenTui.component(CounterSpec).make({ init, update, view }) // apps/tui
 *
 * Nothing here imports a host, so it never touches the DOM or the terminal.
 */
import { Component, Subscription, UiSchema } from "effect/ui";
import { Schema, Stream } from "effect";

/** `initialCount` seeds the Model, such as a terminal app resumed at the count it had. */
export const CounterProps = Schema.Struct({
  initialCount: Schema.optionalKey(Schema.Number),
});
export type CounterProps = typeof CounterProps.Type;

/**
 * A slow count up, a stand-in for long-running work: started with
 * `ClickedCountUp`, it adds one on each `Ticked` until it reaches `to`. Any
 * other click cancels it.
 */
export const CounterTask = Schema.TaggedUnion({
  Idle: {},
  CountingUp: { from: Schema.Number, to: Schema.Number },
  CountedUp: { to: Schema.Number },
});
export type CounterTask = typeof CounterTask.Type;

export const CounterModel = Schema.Struct({
  count: Schema.Number,
  task: CounterTask,
});
export type CounterModel = typeof CounterModel.Type;

export const CounterMessage = UiSchema.TaggedEnum({
  ClickedDecrement: {},
  ClickedIncrement: {},
  ClickedReset: {},
  ClickedCountUp: {},
  Ticked: {},
});

/** The options every host's `component(...)` is called with. */
export const CounterSpec = {
  name: "Counter",
  props: CounterProps,
  model: CounterModel,
  message: CounterMessage,
} as const;

/** How far a count up goes, and how long each step takes. */
export const countUpSteps = 10;
export const countUpInterval = "400 millis";

const idle: CounterTask = { _tag: "Idle" };

// A definition with no elements: `init` and `update` don't depend on a host.
const Counter = Component.define(CounterSpec);

export const init = Counter.init(($) => ({ count: $.props.initialCount ?? 0, task: idle }));

export const update = Counter.update({
  ClickedDecrement: ($) => $.evolve({ count: (count) => count - 1, task: idle }),
  ClickedIncrement: ($) => $.evolve({ count: (count) => count + 1, task: idle }),
  ClickedReset: ($) => $.evolve({ count: 0, task: idle }),
  ClickedCountUp: ($) =>
    $.model.task._tag === "CountingUp"
      ? $
      : $.evolve({
          task: { _tag: "CountingUp", from: $.model.count, to: $.model.count + countUpSteps },
        }),
  Ticked: ($) => {
    const task = $.model.task;
    if (task._tag !== "CountingUp") return $;
    const count = $.model.count + 1;
    return $.evolve({ count, task: count >= task.to ? { _tag: "CountedUp", to: task.to } : task });
  },
});

/** Ticks while a count up runs. A host returns it from `subscriptions`. */
export const countUpTicks = (model: CounterModel) =>
  model.task._tag === "CountingUp" &&
  Subscription.make(
    "CountUp",
    Stream.tick(countUpInterval).pipe(
      Stream.drop(1),
      Stream.map(() => CounterMessage.Ticked()),
    ),
  );

/** How far a count up has got, `0` to `100`, if one runs. */
export const countUpProgress = (model: CounterModel): number | undefined =>
  model.task._tag === "CountingUp"
    ? ((model.count - model.task.from) / (model.task.to - model.task.from)) * 100
    : undefined;

/** Plain derived data any view can show. */
export const title = (model: CounterModel): string => `Counter: ${model.count}`;
