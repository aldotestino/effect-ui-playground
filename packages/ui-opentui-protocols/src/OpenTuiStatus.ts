/**
 * Program status for `@effect/ui-opentui` apps: tells a terminal that
 * supports the Program Status Protocol (OSC 7501) what the app is doing
 * (idle, working, waiting on the user, finished or failed) and why, so it
 * can show it while the user is elsewhere.
 *
 * Report it from the Model, as a Subscription:
 *
 *   const CounterStatus = OpenTuiStatus.make("counter")
 *
 *   subscriptions: ({ model }) => [
 *     model.saving
 *       ? CounterStatus.report({ state: "working", message: "Saving" })
 *       : CounterStatus.report({ state: "idle" }),
 *   ]
 *
 *   OpenTuiProtocols.run(Counter, {}).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
 *
 * A terminal keeps one record per `id`, the root one when there is none. A
 * record lasts while some component returns its `report`: a new value
 * reports again, and when the last `report` of an id goes away and nothing
 * replaces it, the record is cleared. Ids are paths, so `build/test` is
 * beneath `build`, and each component can report a record of its own.
 *
 * When the program ends (Ctrl+C, `OpenTuiCommand.quit()`, a failure), every
 * record is cleared but the `done` and `error` ones, which are left for the
 * user to find. When the terminal goes away, nothing more is written.
 *
 * OpenTUI encodes and writes each report (`NativeSession.setProgramStatus`),
 * and queries whether the terminal supports the protocol
 * (`renderer.capabilities.program_status`). This module decides which
 * reports to send: the protocol has terminals ignore reports they don't
 * understand, so it reports without waiting for the answer.
 *
 * @stability experimental
 */
import { Subscription } from "effect/ui";
import type { ProgramStatus as OpenTuiProgramStatus, ProgramStatusKind } from "@opentui/core";
import { Context, Duration, Effect, type Fiber, Layer, Result, type Scope, Stream } from "effect";
import * as Osc7501 from "./internal/osc7501.ts";

/**
 * What a program is doing.
 *
 * @category models
 */
export type State = Osc7501.State;

/**
 * What a `blocked` program waits for: approval (`permission`), a typed
 * answer (`question`), or a login, token or credential (`auth`).
 *
 * @category models
 */
export type Kind = ProgramStatusKind;

/**
 * One record's status: OpenTUI's `ProgramStatus`, but for `clear`. `kind`
 * goes with `blocked` only, and `progress`, a percentage rounded and clamped
 * to `0`–`100`, with `working` and `blocked`. `message` and `title` are one
 * line each: control characters become spaces, and text past the protocol's
 * limits is cut with an ellipsis.
 *
 * @category models
 */
export type Report = Osc7501.Report;

// --- The service ----------------------------------------------------------------

/**
 * The records this program reports to its terminal. Provided by
 * `OpenTuiProtocols.run`, or by {@link layer} for a host of your own.
 *
 * @category services
 */
export class ProgramStatus extends Context.Service<
  ProgramStatus,
  {
    /**
     * Reports `record` until the Scope closes. Of several holds on one id,
     * the newest is reported. When none is left, the record is cleared.
     */
    readonly hold: (record: Osc7501.Record) => Effect.Effect<void, never, Scope.Scope>;
    /** Reports every record again, for a program that got its terminal back. */
    readonly refresh: Effect.Effect<void>;
    /**
     * Clears every record but the `done` and `error` ones, for a program that
     * ended. Later holds report nothing. Does nothing after `keep`.
     */
    readonly end: Effect.Effect<void>;
    /** Writes nothing more, for a program whose terminal went away. */
    readonly keep: Effect.Effect<void>;
  }
>()("@app/ui-opentui-protocols/OpenTuiStatus/ProgramStatus") {}

/**
 * Options for {@link layer}.
 *
 * @category models
 */
export interface Options {
  /**
   * Sends a report to the terminal, in order with the rest of its output,
   * such as `NativeSession.setProgramStatus`. Returns whether the output took
   * it: a report it dropped, under backpressure say, is sent again later.
   */
  readonly write: (report: OpenTuiProgramStatus) => boolean;
  /**
   * How long a record outlives its last hold, waiting for a replacement,
   * before it is cleared. Also how long a dropped report waits to be sent again.
   */
  readonly grace?: Duration.Input | undefined;
}

/**
 * Provides `ProgramStatus` over a terminal output.
 *
 * @category layers
 */
export const layer = (options: Options): Layer.Layer<ProgramStatus> =>
  Layer.effect(
    ProgramStatus,
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const grace = options.grace ?? Duration.millis(100);

      // Each open hold, oldest first, so the newest of an id is the last one found.
      const holds = new Map<number, Osc7501.Record>();
      let ids = 0;
      // The records the terminal should hold, by id: what a component reports, until a grace
      // after the last report of an id ends.
      const shown = new Map<string, Osc7501.Record>();
      // The records the terminal holds, as far as this program knows: a report the output
      // dropped isn't here, and a clear it dropped leaves what it would have removed.
      let current: ReadonlyMap<string, Osc7501.Record> = new Map();
      // "ended" after `end`, "kept" after `keep`: from then on, holds change nothing.
      let status: "live" | "ended" | "kept" = "live";
      // One grace per id, so a record that keeps changing never delays another's clear.
      const pending = new Map<string, Fiber.Fiber<void>>();
      let retry: Fiber.Fiber<void> | undefined;

      const write = (report: OpenTuiProgramStatus): boolean => {
        try {
          return options.write(report);
        } catch {
          // A report OpenTUI refuses would be refused again. A status is a hint:
          // losing one never fails the app.
          return true;
        }
      };
      const newest = (id: string): Osc7501.Record | undefined => {
        let found: Osc7501.Record | undefined;
        for (const record of holds.values()) if (record.id === id) found = record;
        return found;
      };
      const cancelPending = (id: string): void => {
        pending.get(id)?.interruptUnsafe();
        pending.delete(id);
      };
      const cancelAll = (): void => {
        for (const fiber of pending.values()) fiber.interruptUnsafe();
        pending.clear();
        retry?.interruptUnsafe();
        retry = undefined;
      };
      const afterGrace = (effect: Effect.Effect<void>): Effect.Effect<Fiber.Fiber<void>> =>
        Effect.sleep(grace).pipe(Effect.andThen(effect), Effect.forkIn(scope));

      // Sends what takes the terminal from `current` to `shown`, and tries again after a
      // grace when the output dropped some of it.
      const flush: Effect.Effect<void> = Effect.suspend(() => {
        const before = current;
        const next = new Map(shown);
        // The clears the output took. A plan sends its clears first, so by the time a
        // report is dropped, these are all the clears that went out before it.
        const cleared: Array<string> = [];
        let dropped = false;
        for (const report of Osc7501.plan(before, shown)) {
          const id = report.id ?? "";
          if (write(report)) {
            if (report.state === "clear") cleared.push(id);
            continue;
          }
          dropped = true;
          if (report.state === "clear") {
            for (const [other, record] of before) {
              if (Osc7501.isWithin(other, id) && !shown.has(other)) next.set(other, record);
            }
            continue;
          }
          // The terminal still holds what the report was replacing, unless a clear removed it.
          const previous = before.get(id);
          if (previous === undefined || cleared.some((parent) => Osc7501.isWithin(id, parent))) {
            next.delete(id);
          } else {
            next.set(id, previous);
          }
        }
        current = next;
        if (!dropped || retry !== undefined || status !== "live") return Effect.void;
        return Effect.map(
          afterGrace(
            Effect.suspend(() => {
              retry = undefined;
              return status === "live" ? flush : Effect.void;
            }),
          ),
          (fiber) => {
            retry = fiber;
          },
        );
      });

      const service: Context.Service.Shape<typeof ProgramStatus> = {
        hold: (record) =>
          Effect.acquireRelease(
            Effect.suspend(() => {
              const hold = ++ids;
              holds.set(hold, record);
              if (status !== "live") return Effect.succeed(hold);
              // Reports and replaces now. Its id's grace, if one runs, has nothing left to do.
              cancelPending(record.id);
              shown.set(record.id, record);
              return Effect.as(flush, hold);
            }),
            (hold) =>
              Effect.gen(function* () {
                holds.delete(hold);
                if (status !== "live") return;
                const id = record.id;
                // An older hold of the id that ends changes nothing the terminal shows.
                if (shown.get(id) === newest(id)) return;
                // The newest ended: after a grace, the id falls back to an older hold, or is
                // cleared. Waiting lets a replacement that's about to start report instead, so
                // the record, and everything beneath it, isn't cleared first.
                cancelPending(id);
                pending.set(
                  id,
                  yield* afterGrace(
                    Effect.suspend(() => {
                      pending.delete(id);
                      if (status !== "live") return Effect.void;
                      const fallback = newest(id);
                      if (fallback === undefined) shown.delete(id);
                      else shown.set(id, fallback);
                      return flush;
                    }),
                  ),
                );
              }),
          ).pipe(Effect.asVoid),
        refresh: Effect.suspend(() => {
          if (status !== "live") return Effect.void;
          // Another program may have replaced or cleared any of them meanwhile.
          current = new Map();
          return flush;
        }),
        end: Effect.suspend(() => {
          if (status !== "live") return Effect.void;
          cancelAll();
          status = "ended";
          shown.clear();
          for (const [id, record] of current) {
            if (record.state === "done" || record.state === "error") shown.set(id, record);
          }
          return flush;
        }),
        keep: Effect.sync(() => {
          if (status !== "live") return;
          cancelAll();
          status = "kept";
        }),
      };
      return service;
    }),
  );

// --- What components use ----------------------------------------------------------

/**
 * Declares that the terminal should show `report` for as long as the Model
 * returns this Subscription. Each new value reports again.
 *
 * A report whose `id` or `app` breaks the protocol's grammar reports nothing,
 * and logs why.
 *
 * @category constructors
 */
export const report = (report: Report): Subscription.Subscription<never, ProgramStatus> => {
  const name = `OpenTuiStatus/${report.id ?? ""}`;
  const normalized = Osc7501.normalize(report);
  if (Result.isFailure(normalized)) {
    const reason = normalized.failure.reason;
    return Subscription.make(name, `invalid: ${reason}`, () =>
      Stream.fromEffectDrain(Effect.logWarning(`Status not reported: ${reason}`)).pipe(
        Stream.concat(Stream.never),
      ),
    );
  }
  const record = normalized.success;
  // The normalized report keys the Subscription, so each change reports again.
  return Subscription.make(name, record.key, () =>
    Stream.unwrap(ProgramStatus.use((service) => Effect.as(service.hold(record), Stream.never))),
  );
};

/**
 * A program's reports, each carrying its `app`. Made with {@link make}.
 *
 * @category models
 */
export interface Reporter {
  readonly app: string;
  /** {@link report}, with this program's `app`. */
  readonly report: (report: WithoutApp<Report>) => Subscription.Subscription<never, ProgramStatus>;
}

// Omits `app` from each member of the union, so `state` still decides the rest.
type WithoutApp<R> = R extends unknown ? Omit<R, "app"> : never;

/**
 * Names the program its reports come from. A report replaces its record
 * completely, so each one carries the `app`. Use the program's name: it's
 * what a terminal groups and filters by, never a label.
 *
 * @category constructors
 */
export const make = (app: string): Reporter => {
  if (!Osc7501.isApp(app)) {
    throw new Error(`OpenTuiStatus.make: ${JSON.stringify(app)} isn't 1 to 32 of [A-Za-z0-9_.+-]`);
  }
  return { app, report: (fields) => report({ ...fields, app } as Report) };
};
