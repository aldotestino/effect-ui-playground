// Every export of this module is a component, so an edit to it swaps in place
// in the dev client and keeps the count.
import { CounterMessage, CounterSpec, init, update } from "@app/domain/Counter";
import { Button, Pressable } from "@effect/ui-native/kit";
import * as Native from "@effect/ui-native/Native";

// `symbol` is an SF Symbol name; `fallback` is the text Android draws instead.
const BUTTONS = [
  {
    props: { symbol: "minus", accessibilityLabel: "Decrement" },
    fallback: "-",
    message: CounterMessage.ClickedDecrement(),
  },
  {
    props: { label: "Reset", symbol: "arrow.counterclockwise" },
    fallback: "Reset",
    message: CounterMessage.ClickedReset(),
  },
  {
    props: { symbol: "plus", accessibilityLabel: "Increment" },
    fallback: "+",
    message: CounterMessage.ClickedIncrement(),
  },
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
        // No background: iOS draws the root view's (white in light mode), and
        // macOS shows the window's glass backdrop through it.
      })
      .children(
        h.text
          .style({ fontSize: 64, fontWeight: "bold", color: "#1f2937" })
          .children(String(model.count)),
        h.view.style({ flexDirection: "row", alignItems: "center", gap: 16 }).children(
          // UIButton on iOS (Liquid Glass on 26), NSButton on macOS. Android
          // has no native button here, so it mounts the Pressable instead.
          BUTTONS.map(({ props, fallback, message }) =>
            Button(h, {
              props: { ...props, size: "large" },
              onActivate: message,
              fallback: Pressable(h, {
                onPress: message,
                props: { pressedStyle: { backgroundColor: "#374151" } },
              })
                .style({ backgroundColor: "black", paddingHorizontal: 20, paddingVertical: 12 })
                .children(h.text.style({ color: "white", fontSize: 18 }).children(fallback)),
            }),
          ),
        ),
      ),
});
