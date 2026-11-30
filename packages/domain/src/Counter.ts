/**
 * The Counter's logic, shared by every host: its Schemas, `init` and
 * `update`. Each app finishes it with its own view:
 *
 *   Html.component(CounterSpec).make({ init, update, view })    // apps/web
 *   OpenTui.component(CounterSpec).make({ init, update, view }) // apps/tui
 *
 * Nothing here imports a host, so it never touches the DOM or the terminal.
 */
import { Component, UiSchema } from "@effect/ui";
import { Schema } from "effect";

/** `initialCount` seeds the Model, such as a terminal app resumed at the count it had. */
export const CounterProps = Schema.Struct({
  initialCount: Schema.optionalKey(Schema.Number),
});
export type CounterProps = typeof CounterProps.Type;

export const CounterModel = Schema.Struct({
  count: Schema.Number,
});
export type CounterModel = typeof CounterModel.Type;

export const CounterMessage = UiSchema.TaggedEnum({
  ClickedDecrement: {},
  ClickedIncrement: {},
  ClickedReset: {},
});

/** The options every host's `component(...)` is called with. */
export const CounterSpec = {
  name: "Counter",
  props: CounterProps,
  model: CounterModel,
  message: CounterMessage,
} as const;

// A definition with no elements: `init` and `update` don't depend on a host.
const Counter = Component.define(CounterSpec);

export const init = Counter.init(($) => ({ count: $.props.initialCount ?? 0 }));

export const update = Counter.update({
  ClickedDecrement: ($) => $.evolve({ count: (count) => count - 1 }),
  ClickedIncrement: ($) => $.evolve({ count: (count) => count + 1 }),
  ClickedReset: ($) => $.evolve({ count: 0 }),
});

/** Plain derived data any view can show. */
export const title = (model: CounterModel): string => `Counter: ${model.count}`;
