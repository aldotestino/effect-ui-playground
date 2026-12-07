// Every export of this module is a component, so an edit to it swaps in place
// and keeps the count.
import { CounterMessage, CounterSpec, init, update } from "@app/domain/Counter";
import { Button, PlatformColor } from "@effect/ui-native/kit";
import * as Native from "@effect/ui-native/Native";

// `symbol` is an SF Symbol name.
const BUTTONS = [
  {
    props: { symbol: "minus", accessibilityLabel: "Decrement" },
    message: CounterMessage.ClickedDecrement(),
  },
  {
    props: { label: "Reset", symbol: "arrow.counterclockwise" },
    message: CounterMessage.ClickedReset(),
  },
  {
    props: { symbol: "plus", accessibilityLabel: "Increment" },
    message: CounterMessage.ClickedIncrement(),
  },
];

// NSColor's labelColor: dark text in light mode, light text in dark mode.
// (The kit's `ios` key names the semantic colour, which macOS resolves too.)
const label = PlatformColor.make({ ios: "labelColor", fallback: "black" });

// The logic comes from @app/domain; only the view is macOS's.
export const Counter = Native.component(CounterSpec).make({
  init,
  update,
  view: (h, model) =>
    // No background: the window's glass backdrop (EffectUIWindow, in
    // AppDelegate.swift) shows through.
    h.view.style({ flex: 1, alignItems: "center", justifyContent: "center", gap: 24 }).children(
      h.text
        .style({ fontSize: 64, fontWeight: "bold", color: label })
        .children(String(model.count)),
      h.view.style({ flexDirection: "row", alignItems: "center", gap: 16 }).children(
        // NSButton, with a glass bezel on macOS 26. The tint keeps the bezel
        // visible on the window's glass.
        BUTTONS.map(({ props, message }) =>
          Button(h, {
            props: { ...props, size: "large", tint: "rgba(115, 115, 115, 0.4)" },
            onActivate: message,
          }),
        ),
      ),
    ),
});
