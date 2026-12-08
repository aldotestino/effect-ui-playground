import {
  CounterMessage,
  CounterProps,
  CounterSpec,
  CounterTask,
  countUpProgress,
  countUpTicks,
  init,
  title,
  update,
  type CounterModel,
} from "@app/domain/Counter";
import { OpenTuiResume, OpenTuiStatus } from "@app/ui-opentui-protocols";
import { Head } from "effect/ui";
import { OpenTui, OpenTuiSubscription } from "@effect/ui-opentui";
import { RGBA } from "@opentui/core";

// Terminal palette colours, so the user's theme supplies the actual colours.
const MUTED = RGBA.fromIndex(8);

const BUTTONS = [
  { label: "-", message: CounterMessage.ClickedDecrement() },
  { label: "Reset", message: CounterMessage.ClickedReset() },
  { label: "+", message: CounterMessage.ClickedIncrement() },
  { label: "Count up", message: CounterMessage.ClickedCountUp() },
];

const SHORTCUTS = [
  { key: "down", message: CounterMessage.ClickedDecrement(), repeat: true },
  { key: "up", message: CounterMessage.ClickedIncrement(), repeat: true },
  { key: "r", message: CounterMessage.ClickedReset() },
  { key: "c", message: CounterMessage.ClickedCountUp() },
];

// After a terminal restart, the Counter comes back with the props it reported.
export const CounterResume = OpenTuiResume.make("effect-ui-counter", CounterProps);

// What the terminal shows while the user is elsewhere: working while it counts up,
// done once it got there, until the next click.
export const CounterStatus = OpenTuiStatus.make("effect-ui-counter");

const describeTask = (model: CounterModel): string =>
  CounterTask.match(model.task, {
    Idle: () => `Count is ${model.count}`,
    CountingUp: ({ to }) => `Counting up to ${to}`,
    CountedUp: ({ to }) => `Counted up to ${to}`,
  });

const status = (model: CounterModel) => {
  const message = describeTask(model);
  return CounterTask.match(model.task, {
    Idle: () => CounterStatus.report({ state: "idle", message }),
    CountingUp: () =>
      CounterStatus.report({ state: "working", progress: countUpProgress(model), message }),
    CountedUp: () => CounterStatus.report({ state: "done", message }),
  });
};

// The logic comes from @app/domain; only the view and the keys are the terminal's.
export const Counter = OpenTui.component(CounterSpec).make({
  init,
  update,
  subscriptions: ({ model }) => [
    OpenTuiSubscription.shortcuts(SHORTCUTS),
    countUpTicks(model),
    CounterResume.report({ initialCount: model.count }),
    status(model),
  ],
  head: ({ model }) => [Head.title(title(model))],
  view: (h, model) =>
    h.box
      .style({ flexDirection: "column", alignItems: "center", padding: 1, gap: 1 })
      .children(
        h.text.children(h.b(String(model.count))),
        h.box
          .style({ flexDirection: "row", gap: 2 })
          .children(
            BUTTONS.map(({ label, message }) =>
              h.box
                .style({ border: true, paddingLeft: 1, paddingRight: 1 })
                .on("mousedown", message)
                .children(h.text(label)),
            ),
          ),
        h.text
          .style({ fg: MUTED })
          .children(
            model.task._tag === "CountingUp"
              ? `${describeTask(model)}. -, + or Reset stops.`
              : "Click a button, or Up/Down/R/C. Ctrl+C quits.",
          ),
      ),
});
