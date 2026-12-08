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
import type * as Osc7501 from "../internal/osc7501.ts";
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
      // Each open hold, oldest first. As in `OpenTuiStatus.layer`, the newest hold of an id
      // is reported, and when it ends an older one still open is reported again.
      const holds = new Map<number, Osc7501.Record>();
      let ids = 0;
      const service: Context.Service.Shape<typeof OpenTuiStatus.ProgramStatus> = {
        hold: (record) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const hold = ++ids;
              holds.set(hold, record);
              return hold;
            }),
            (hold) =>
              Effect.sync(() => {
                holds.delete(hold);
              }),
          ).pipe(Effect.asVoid),
        refresh: Effect.void,
        end: Effect.void,
        keep: Effect.void,
      };
      const test: TestOpenTuiStatus = {
        reported: (id = "") => {
          let found: Osc7501.Record | undefined;
          for (const record of holds.values()) if (record.id === id) found = record;
          return Option.map(Option.fromUndefinedOr(found), (record) => record.report);
        },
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
