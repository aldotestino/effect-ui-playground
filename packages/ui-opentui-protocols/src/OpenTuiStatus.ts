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
import * as StatusRecords from "./internal/statusRecords.ts";

/**
 * What a program is doing.
 *
 * @category models
 */
export type State = StatusRecords.State;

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
export type Report = StatusRecords.Report;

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
    readonly hold: (record: StatusRecords.Record) => Effect.Effect<void, never, Scope.Scope>;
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
  /** Sends a report to the terminal, in order with the rest of its output, such as `NativeSession.setProgramStatus`. */
  readonly write: (report: OpenTuiProgramStatus) => void;
  /** How long a record outlives its last hold, waiting for a replacement, before it is cleared. */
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

      // Each open hold, oldest first, so a later one of the same id wins.
      const holds = new Map<number, StatusRecords.Record>();
      let ids = 0;
      // The records the terminal holds, as far as this program knows.
      let current: ReadonlyMap<string, StatusRecords.Record> = new Map();
      // "ended" after `end`, "kept" after `keep`: from then on, holds change nothing.
      let status: "live" | "ended" | "kept" = "live";
      let pending: Fiber.Fiber<void> | undefined;

      const write = (report: OpenTuiProgramStatus): void => {
        try {
          options.write(report);
        } catch {
          // A status is a hint: losing one never fails the app.
        }
      };
      const syncTo = (target: ReadonlyMap<string, StatusRecords.Record>): void => {
        for (const report of StatusRecords.plan(current, target)) write(report);
        current = target;
      };
      const held = (): Map<string, StatusRecords.Record> => {
        const target = new Map<string, StatusRecords.Record>();
        for (const record of holds.values()) target.set(record.id, record);
        return target;
      };
      const cancelPending = (): void => {
        pending?.interruptUnsafe();
        pending = undefined;
      };

      const service: Context.Service.Shape<typeof ProgramStatus> = {
        hold: (record) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const id = ++ids;
              holds.set(id, record);
              // Reports and replaces now, but clears only after the grace, so a record whose
              // replacement is about to start isn't cleared first. Its children would go with it.
              if (status === "live") syncTo(new Map([...current, ...held()]));
              return id;
            }),
            (id) =>
              Effect.gen(function* () {
                holds.delete(id);
                if (status !== "live") return;
                cancelPending();
                pending = yield* Effect.sleep(grace).pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      pending = undefined;
                      if (status === "live") syncTo(held());
                    }),
                  ),
                  Effect.forkIn(scope),
                );
              }),
          ).pipe(Effect.asVoid),
        refresh: Effect.sync(() => {
          if (status !== "live") return;
          // Another program may have replaced or cleared any of them meanwhile.
          for (const record of current.values()) write(record.report);
        }),
        end: Effect.sync(() => {
          if (status !== "live") return;
          cancelPending();
          status = "ended";
          syncTo(
            new Map(
              [...current].filter(
                ([, record]) => record.state === "done" || record.state === "error",
              ),
            ),
          );
        }),
        keep: Effect.sync(() => {
          if (status !== "live") return;
          cancelPending();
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
  const normalized = StatusRecords.normalize(report);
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
  if (!StatusRecords.isApp(app)) {
    throw new Error(`OpenTuiStatus.make: ${JSON.stringify(app)} isn't 1 to 32 of [A-Za-z0-9_.+-]`);
  }
  return { app, report: (fields) => report({ ...fields, app } as Report) };
};
