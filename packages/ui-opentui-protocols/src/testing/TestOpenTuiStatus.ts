/**
 * A test `ProgramStatus` for `TestHost`, `Story` and `Scene` tests: it writes
 * nothing to a terminal, and records what components report.
 *
 *   yield* TestHost.mount(Counter, {})
 *   yield* TestOpenTuiStatus.reported() // => Option.some({ state: "idle", ... })
 *
 * @stability experimental
 */
import { Context, Effect, Layer, Option } from "effect";
import type * as StatusRecords from "../internal/statusRecords.ts";
import * as OpenTuiStatus from "../OpenTuiStatus.ts";

/**
 * What the test `ProgramStatus` saw.
 *
 * @category services
 */
export interface TestOpenTuiStatus {
  /** The report a component makes for `id` now, the root record when absent, as it is sent. */
  readonly reported: (id?: string) => Option.Option<OpenTuiStatus.Report>;
}

/**
 * The `TestOpenTuiStatus` service.
 *
 * @category services
 */
export const TestOpenTuiStatus: Context.Service<TestOpenTuiStatus, TestOpenTuiStatus> =
  Context.Service<TestOpenTuiStatus>("@app/ui-opentui-protocols/testing/TestOpenTuiStatus");

/**
 * Provides a test `ProgramStatus` and its `TestOpenTuiStatus`.
 *
 * @category layers
 */
export const layer: Layer.Layer<OpenTuiStatus.ProgramStatus | TestOpenTuiStatus> =
  Layer.effectContext(
    Effect.sync(() => {
      // Each hold owns its id's record until a newer hold takes it, so a Subscription
      // whose replacement starts before it closes doesn't take the new record with it.
      const holding = new Map<
        string,
        { readonly hold: number; readonly record: StatusRecords.Record }
      >();
      let holds = 0;
      const service: Context.Service.Shape<typeof OpenTuiStatus.ProgramStatus> = {
        hold: (record) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const hold = ++holds;
              holding.set(record.id, { hold, record });
              return hold;
            }),
            (hold) =>
              Effect.sync(() => {
                if (holding.get(record.id)?.hold === hold) holding.delete(record.id);
              }),
          ).pipe(Effect.asVoid),
        refresh: Effect.void,
        end: Effect.void,
        keep: Effect.void,
      };
      const test: TestOpenTuiStatus = {
        reported: (id = "") =>
          Option.map(Option.fromUndefinedOr(holding.get(id)), ({ record }) => record.report),
      };
      return Context.make(OpenTuiStatus.ProgramStatus, service).pipe(
        Context.add(TestOpenTuiStatus, test),
      );
    }),
  );

/**
 * The report a component makes for `id` now, the root record when absent.
 *
 * @category testing
 */
export const reported = (
  id?: string,
): Effect.Effect<Option.Option<OpenTuiStatus.Report>, never, TestOpenTuiStatus> =>
  TestOpenTuiStatus.useSync((test) => test.reported(id));
