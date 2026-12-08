import { Case } from "effect/ui/testing";
import { CounterMessage } from "@app/domain/Counter";
import { Counter } from "./Counter.ts";

// Each case is at /__workbench/Counter/<key> while `vite` runs.
export const CounterCases = Case.make(Counter, {
  zero: {},
  negative: { model: { count: -3, task: { _tag: "Idle" } } },
  incremented: {
    messages: [CounterMessage.ClickedIncrement(), CounterMessage.ClickedIncrement()],
  },
});
