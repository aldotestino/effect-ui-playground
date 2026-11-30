/**
 * How a run's end decides what happens to its record and files: kept when the
 * terminal went away, cleared and deleted on any other end. Kept apart from
 * the renderer, so tests can drive it with `process.emit` and a fake app.
 *
 * @internal
 */
import type { Context } from "effect";
import { Effect, type Scope } from "effect";
import type { ProgramResume } from "../OpenTuiResume.ts";
import * as Process from "./process.ts";

/** What a run's end needs from `ProgramResume`. */
export type Resume = Pick<
  Context.Service.Shape<typeof ProgramResume>,
  "clear" | "forget" | "keep" | "refresh"
>;

// Prepended, so it runs before every listener already there. `NodeRuntime.runMain`'s
// interrupts the app synchronously, renderer included, before later listeners run.
const listen = (signals: ReadonlyArray<NodeJS.Signals>, listener: () => void) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      for (const signal of signals) process.prependListener(signal, listener);
    }),
    () =>
      Effect.sync(() => {
        for (const signal of signals) process.off(signal, listener);
      }),
  );

/**
 * Runs `app` with the policy for how it ends. `app` gets the callback to hand
 * the renderer's `onDestroy`, which clears the record unless the terminal is
 * gone. `exitSignals` is the renderer's list, `undefined` for OpenTUI's own.
 */
export const run = <A, E, R>(
  resume: Resume,
  exitSignals: ReadonlyArray<NodeJS.Signals> | undefined,
  app: (onDestroy: () => void) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R | Scope.Scope> =>
  Effect.gen(function* () {
    // Kept before anything else reacts to the signal, so neither the clear nor the forget
    // does anything. Only on signals that end the run: a run that goes on must still clear
    // when it ends later.
    yield* listen(Process.terminalGoneSignalsFor(exitSignals), () => Effect.runSync(resume.keep));
    yield* listen(["SIGCONT"], () => Effect.runSync(resume.refresh));
    return yield* app(() => Effect.runSync(resume.clear)).pipe(Effect.ensuring(resume.forget));
  });
