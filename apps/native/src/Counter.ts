// Every export of this module is a component, so an edit to it swaps in place
// in the dev client and keeps the count.
import { CounterMessage, CounterSpec, init, update } from "@app/domain/Counter";
import { Pressable } from "@effect/ui-native/kit";
import * as Native from "@effect/ui-native/Native";

const BUTTONS = [
  { label: "-", message: CounterMessage.ClickedDecrement() },
  { label: "Reset", message: CounterMessage.ClickedReset() },
  { label: "+", message: CounterMessage.ClickedIncrement() },
];

// The logic comes from @app/domain; only the view is native's.
export const Counter = Native.component(CounterSpec).make({
  init,
  update,
  view: (h, model) =>
    h.view
      .style({
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        gap: 24,
        backgroundColor: "white",
      })
      .children(
        h.text
          .style({ fontSize: 64, fontWeight: "bold", color: "#1f2937" })
          .children(String(model.count)),
        h.view.style({ flexDirection: "row", gap: 16 }).children(
          BUTTONS.map(({ label, message }) =>
            Pressable(h, {
              onPress: message,
              props: { pressedStyle: { backgroundColor: "#374151" } },
            })
              .style({ backgroundColor: "black", paddingHorizontal: 20, paddingVertical: 12 })
              .children(h.text.style({ color: "white", fontSize: 18 }).children(label)),
          ),
        ),
      ),
});
