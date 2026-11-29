import { CounterMessage, CounterSpec, init, title, update } from "@app/domain/Counter";
import { Head } from "@effect/ui";
import { Button } from "@effect/ui-kit";
import { Html } from "@effect/ui/html";

const BUTTON_CLASS = "bg-black text-white hover:bg-gray-700 px-4 py-2 transition";

// The logic comes from @app/domain; only the view is the web's.
export const Counter = Html.component(CounterSpec).make({
  init,
  update,
  head: ({ model }) => [Head.title(title(model))],
  view: (h, model) =>
    h.div
      .class("min-h-screen bg-white flex flex-col items-center justify-center gap-6 p-6")
      .children(
        h.p.class("text-6xl font-bold text-gray-800").children(String(model.count)),
        h.div
          .class("flex flex-wrap justify-center gap-4")
          .children(
            Button(h, { onPress: CounterMessage.ClickedDecrement() })
              .class(BUTTON_CLASS)
              .children("-"),
            Button(h, { onPress: CounterMessage.ClickedReset() })
              .class(BUTTON_CLASS)
              .children("Reset"),
            Button(h, { onPress: CounterMessage.ClickedIncrement() })
              .class(BUTTON_CLASS)
              .children("+"),
          ),
      ),
});
