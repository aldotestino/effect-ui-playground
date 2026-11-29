import { CounterMessage, CounterSpec, init, title, update } from "@app/domain/Counter";
import { Head } from "@effect/ui";
import { OpenTui, OpenTuiSubscription } from "@effect/ui-opentui";
import { RGBA } from "@opentui/core";

// Terminal palette colours, so the user's theme supplies the actual colours.
const MUTED = RGBA.fromIndex(8);

const BUTTONS = [
  { label: "-", message: CounterMessage.ClickedDecrement() },
  { label: "Reset", message: CounterMessage.ClickedReset() },
  { label: "+", message: CounterMessage.ClickedIncrement() },
];

const SHORTCUTS = [
  { key: "down", message: CounterMessage.ClickedDecrement(), repeat: true },
  { key: "up", message: CounterMessage.ClickedIncrement(), repeat: true },
  { key: "r", message: CounterMessage.ClickedReset() },
];

// The logic comes from @app/domain; only the view and the keys are the terminal's.
export const Counter = OpenTui.component(CounterSpec).make({
  init,
  update,
  subscriptions: () => [OpenTuiSubscription.shortcuts(SHORTCUTS)],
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
        h.text.style({ fg: MUTED }).children("Click a button, or Up/Down/R. Ctrl+C quits."),
      ),
});
