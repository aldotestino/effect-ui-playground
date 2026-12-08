/**
 * How a run's end decides what the terminal keeps: everything when the
 * terminal went away, only what the protocols leave for the user on any
 * other end. Kept apart from the renderer, so tests can drive it with
 * `process.emit` and a fake app.
 *
 * @internal
 */
import type { Context } from "effect";
import { Effect, type Scope } from "effect";
import type { ProgramResume } from "../OpenTuiResume.ts";
import type { ProgramStatus } from "../OpenTuiStatus.ts";
import * as Process from "./process.ts";

/** What a protocol does as a run ends. */
export interface Lifecycle {
  /** The terminal went away: from now on, change nothing. Runs inside a signal listener. */
  readonly keep: Effect.Effect<void>;
  /** The program ended: tidy what the terminal shows. Runs inside the renderer's `destroy()`. */
  readonly end: Effect.Effect<void>;
  /** The program got its terminal back after a stop. Runs inside a signal listener. */
  readonly refresh: Effect.Effect<void>;
  /** After the app, whichever way it ended. */
  readonly finalize: Effect.Effect<void>;
}

/** Resume's part: a program that ended clears its record and deletes its files. */
export const resume = (service: Context.Service.Shape<typeof ProgramResume>): Lifecycle => ({
  keep: service.keep,
  end: service.clear,
  refresh: service.refresh,
  finalize: service.forget,
});

/** Status's part: a program that ended clears every record but the `done` and `error` ones. */
export const status = (service: Context.Service.Shape<typeof ProgramStatus>): Lifecycle => ({
  keep: service.keep,
  end: service.end,
  refresh: service.refresh,
  finalize: Effect.void,
});

/** Every part, in order. */
export const all = (...parts: ReadonlyArray<Lifecycle>): Lifecycle => ({
  keep: Effect.forEach(parts, (part) => part.keep, { discard: true }),
  end: Effect.forEach(parts, (part) => part.end, { discard: true }),
  refresh: Effect.forEach(parts, (part) => part.refresh, { discard: true }),
  finalize: Effect.forEach(parts, (part) => part.finalize, { discard: true }),
});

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
 * the renderer's `onDestroy`, which ends every protocol unless the terminal
 * is gone. `exitSignals` is the renderer's list, `undefined` for OpenTUI's own.
 */
export const run = <A, E, R>(
  lifecycle: Lifecycle,
  exitSignals: ReadonlyArray<NodeJS.Signals> | undefined,
  app: (onDestroy: () => void) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R | Scope.Scope> =>
  Effect.gen(function* () {
    // Kept before anything else reacts to the signal, so `end` and `finalize` do nothing.
    // Only on signals that end the run: a run that goes on must still end properly later.
    yield* listen(Process.terminalGoneSignalsFor(exitSignals), () =>
      Effect.runSync(lifecycle.keep),
    );
    yield* listen(["SIGCONT"], () => Effect.runSync(lifecycle.refresh));
    return yield* app(() => Effect.runSync(lifecycle.end)).pipe(
      Effect.ensuring(lifecycle.finalize),
    );
  });
