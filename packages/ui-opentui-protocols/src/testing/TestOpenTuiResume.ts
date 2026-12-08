/**
 * A test `ProgramResume` for `TestHost`, `Story` and `Scene` tests: it writes
 * nothing to a terminal or a disk, records what components report, and gives
 * `restore` the values a test says the run resumed with.
 *
 *   const Test = TestOpenTuiResume.layer(TestOpenTuiResume.resumed(CounterResume, { initialCount: 3 }))
 *
 *   yield* TestHost.mount(Counter, CounterResume.restore({}))
 *   yield* TestOpenTuiResume.reported(CounterResume) // => Option.some({ initialCount: 3 })
 *
 * @stability experimental
 */
import { Context, Effect, Layer, Option } from "effect";
import * as OpenTuiResume from "../OpenTuiResume.ts";

/**
 * What the test `ProgramResume` saw.
 *
 * @category services
 */
export interface TestOpenTuiResume {
  /** The value `resumable` reports now, if a component reports it. */
  readonly reported: <A>(resumable: OpenTuiResume.Resumable<A>) => Option.Option<A>;
  /** How many times the record was cleared for a program that ended. */
  readonly cleared: () => number;
}

/**
 * The `TestOpenTuiResume` service.
 *
 * @category services
 */
export const TestOpenTuiResume: Context.Service<TestOpenTuiResume, TestOpenTuiResume> =
  Context.Service<TestOpenTuiResume>("@app/ui-opentui-protocols/testing/TestOpenTuiResume");

/**
 * A value a test run starts resumed with. Made with {@link resumed}.
 *
 * @category models
 */
export interface Resumed {
  readonly name: string;
  readonly text: string;
}

/**
 * Starts the test run as if it were resumed with `value` for `resumable`.
 *
 * @category constructors
 */
export const resumed = <A>(resumable: OpenTuiResume.Resumable<A>, value: A): Resumed => ({
  name: resumable.name,
  text: resumable.encode(value),
});

/**
 * Provides a test `ProgramResume` and its `TestOpenTuiResume`. Without
 * `resumed` values, every `restore` returns its fallback, as in a fresh run.
 *
 * @category layers
 */
export const layer = (
  ...resumed: ReadonlyArray<Resumed>
): Layer.Layer<OpenTuiResume.ProgramResume | TestOpenTuiResume> =>
  Layer.effectContext(
    Effect.sync(() => {
      const saved = new Map(resumed.map(({ name, text }) => [name, text]));
      // Each hold owns its name's value until a newer hold takes it, so a Subscription
      // whose replacement starts before it closes doesn't take the new value with it.
      const holding = new Map<string, { readonly id: number; readonly text: string }>();
      let ids = 0;
      let cleared = 0;
      const service: Context.Service.Shape<typeof OpenTuiResume.ProgramResume> = {
        supported: true,
        hold: (name, text) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const id = ++ids;
              holding.set(name, { id, text });
              return id;
            }),
            (id) =>
              Effect.sync(() => {
                if (holding.get(name)?.id === id) holding.delete(name);
              }),
          ).pipe(Effect.asVoid),
        load: (name) => Effect.succeed(Option.fromUndefinedOr(saved.get(name))),
        clear: Effect.sync(() => {
          cleared++;
        }),
        refresh: Effect.void,
        forget: Effect.void,
        keep: Effect.void,
      };
      const test: TestOpenTuiResume = {
        reported: (resumable) =>
          Option.flatMap(Option.fromUndefinedOr(holding.get(resumable.name)), ({ text }) =>
            resumable.decode(text),
          ),
        cleared: () => cleared,
      };
      return Context.make(OpenTuiResume.ProgramResume, service).pipe(
        Context.add(TestOpenTuiResume, test),
      );
    }),
  );

/**
 * The value `resumable` reports now, if a component reports it.
 *
 * @category testing
 */
export const reported = <A>(
  resumable: OpenTuiResume.Resumable<A>,
): Effect.Effect<Option.Option<A>, never, TestOpenTuiResume> =>
  TestOpenTuiResume.useSync((test) => test.reported(resumable));
