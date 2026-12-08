import { assert, describe, it } from "@effect/vitest";
import type { ProgramStatus } from "@opentui/core";
import { Context, Effect, Exit, Layer, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as Shutdown from "./internal/shutdown.ts";
import * as OpenTuiStatus from "./OpenTuiStatus.ts";

// What each written report says, its fields in order: "working id=build message=Compiling".
const read = (report: ProgramStatus): string =>
  Object.entries(report)
    .map(([key, value]) => (key === "state" ? String(value) : `${key}=${value}`))
    .join(" ");

const setup = Effect.fn("setup")(function* (
  options: {
    // Whether the output drops this report, as OpenTUI does under backpressure.
    readonly drops?: (report: string) => boolean;
  } = {},
) {
  // Only what the output took.
  const written: Array<ProgramStatus> = [];
  const context = yield* Layer.build(
    OpenTuiStatus.layer({
      write: (report) => {
        if (options.drops?.(read(report)) === true) return false;
        written.push(report);
        return true;
      },
    }),
  );
  const service = Context.get(context, OpenTuiStatus.ProgramStatus);
  // Runs a Subscription as the runtime would, until its Scope closes.
  const subscribe = Effect.fn("subscribe")(function* (subscription: {
    readonly stream: Stream.Stream<never, never, OpenTuiStatus.ProgramStatus>;
  }) {
    const scope = yield* Scope.make();
    yield* Stream.runDrain(subscription.stream).pipe(
      Effect.provideContext(context),
      Effect.forkIn(scope),
    );
    for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
    return scope;
  });
  const end = (scope: Scope.Closeable) => Scope.close(scope, Exit.void);
  // Past the grace a record outlives its last hold.
  const settle = TestClock.adjust("1 second");
  return { service, subscribe, end, settle, seen: () => written.map(read) };
});

const Build = OpenTuiStatus.make("build");

describe("OpenTuiStatus", () => {
  describe("the records", () => {
    it.effect("reports each value, and a replacement without clearing in between", () =>
      Effect.gen(function* () {
        const { subscribe, end, settle, seen } = yield* setup();
        const working = yield* subscribe(
          Build.report({ state: "working", progress: 50, message: "Compiling" }),
        );
        yield* end(working);
        yield* subscribe(Build.report({ state: "done", message: "Built" }));
        yield* settle;
        assert.deepStrictEqual(seen(), [
          "working progress=50 app=build message=Compiling",
          "done app=build message=Built",
        ]);
      }),
    );

    it.effect("clears a record once its last report ends with no replacement", () =>
      Effect.gen(function* () {
        const { subscribe, end, settle, seen } = yield* setup();
        yield* subscribe(Build.report({ state: "idle" }));
        const test = yield* subscribe(Build.report({ state: "working", id: "test" }));
        yield* end(test);
        yield* settle;
        assert.deepStrictEqual(seen(), [
          "idle app=build",
          "working id=test app=build",
          "clear id=test",
        ]);
      }),
    );

    it.effect("reports the newest of two reports of one id, and the older one when it ends", () =>
      Effect.gen(function* () {
        const { subscribe, end, settle, seen } = yield* setup();
        yield* subscribe(OpenTuiStatus.report({ state: "idle", message: "older" }));
        const newer = yield* subscribe(OpenTuiStatus.report({ state: "idle", message: "newer" }));
        yield* end(newer);
        yield* settle;
        assert.deepStrictEqual(seen(), [
          "idle message=older",
          "idle message=newer",
          "idle message=older",
        ]);
      }),
    );

    it.effect("reports the records beneath a cleared one again", () =>
      Effect.gen(function* () {
        const { subscribe, end, settle, seen } = yield* setup();
        const root = yield* subscribe(Build.report({ state: "working" }));
        yield* subscribe(
          OpenTuiStatus.report({ state: "blocked", id: "deploy", kind: "permission" }),
        );
        yield* end(root);
        yield* settle;
        assert.deepStrictEqual(seen(), [
          "working app=build",
          "blocked id=deploy kind=permission",
          "clear",
          "blocked id=deploy kind=permission",
        ]);
      }),
    );

    it.effect("reports every record again on refresh", () =>
      Effect.gen(function* () {
        const { service, subscribe, seen } = yield* setup();
        yield* subscribe(Build.report({ state: "idle" }));
        yield* service.refresh;
        assert.deepStrictEqual(seen(), ["idle app=build", "idle app=build"]);
      }),
    );

    it.effect("clears a record on time while another keeps changing", () =>
      Effect.gen(function* () {
        const { subscribe, end, seen } = yield* setup();
        const test = yield* subscribe(Build.report({ state: "working", id: "test" }));
        let root = yield* subscribe(Build.report({ state: "working", progress: 0 }));
        yield* end(test);
        // The root changes every 50 ms, each change ending a hold, for longer than the grace.
        for (let progress = 10; progress <= 40; progress += 10) {
          yield* TestClock.adjust("50 millis");
          yield* end(root);
          root = yield* subscribe(Build.report({ state: "working", progress }));
        }
        assert.include(seen(), "clear id=test");
      }),
    );

    it.effect("sends a report the output dropped again, after a grace", () =>
      Effect.gen(function* () {
        let dropping = true;
        const { subscribe, end, settle, seen } = yield* setup({
          drops: (report) => dropping && report.startsWith("done"),
        });
        const working = yield* subscribe(Build.report({ state: "working" }));
        yield* end(working);
        yield* subscribe(Build.report({ state: "done" }));
        assert.deepStrictEqual(seen(), ["working app=build"]);
        dropping = false;
        yield* settle;
        assert.deepStrictEqual(seen(), ["working app=build", "done app=build"]);
      }),
    );

    it.effect("sends a clear the output dropped again, after a grace", () =>
      Effect.gen(function* () {
        let dropping = true;
        const { subscribe, end, settle, seen } = yield* setup({
          drops: (report) => dropping && report.startsWith("clear"),
        });
        const test = yield* subscribe(Build.report({ state: "working", id: "test" }));
        yield* end(test);
        yield* TestClock.adjust("150 millis");
        assert.deepStrictEqual(seen(), ["working id=test app=build"]);
        dropping = false;
        yield* settle;
        assert.deepStrictEqual(seen(), ["working id=test app=build", "clear id=test"]);
      }),
    );

    it.effect("clears the record a dropped change was replacing, when the program ends", () =>
      Effect.gen(function* () {
        const { service, subscribe, end, seen } = yield* setup({
          drops: (report) => report.startsWith("working progress=50"),
        });
        const at40 = yield* subscribe(Build.report({ state: "working", progress: 40 }));
        yield* end(at40);
        yield* subscribe(Build.report({ state: "working", progress: 50 }));
        yield* service.end;
        assert.deepStrictEqual(seen(), ["working progress=40 app=build", "clear"]);
      }),
    );

    it.effect("clears the record a dropped change was replacing, when its report ends", () =>
      Effect.gen(function* () {
        let dropping = true;
        const { subscribe, end, settle, seen } = yield* setup({
          drops: (report) => dropping && report.startsWith("working id=t progress=2"),
        });
        const first = yield* subscribe(Build.report({ state: "working", id: "t", progress: 1 }));
        yield* end(first);
        const second = yield* subscribe(Build.report({ state: "working", id: "t", progress: 2 }));
        yield* end(second);
        yield* TestClock.adjust("150 millis");
        dropping = false;
        yield* settle;
        assert.deepStrictEqual(seen(), ["working id=t progress=1 app=build", "clear id=t"]);
      }),
    );

    it.effect("sends a record again when its re-report after a clear was dropped", () =>
      Effect.gen(function* () {
        let dropping = true;
        const { subscribe, end, settle, seen } = yield* setup({
          drops: (report): boolean =>
            dropping && seen().includes("clear") && report.startsWith("blocked"),
        });
        const root = yield* subscribe(Build.report({ state: "working" }));
        yield* subscribe(OpenTuiStatus.report({ state: "blocked", id: "deploy" }));
        yield* end(root);
        yield* TestClock.adjust("150 millis");
        assert.deepStrictEqual(seen(), ["working app=build", "blocked id=deploy", "clear"]);
        dropping = false;
        yield* settle;
        assert.deepStrictEqual(seen(), [
          "working app=build",
          "blocked id=deploy",
          "clear",
          "blocked id=deploy",
        ]);
      }),
    );

    it.effect("reports nothing for an id outside the grammar", () =>
      Effect.gen(function* () {
        const { subscribe, seen } = yield* setup();
        yield* subscribe(OpenTuiStatus.report({ state: "idle", id: "no spaces" }));
        assert.deepStrictEqual(seen(), []);
      }),
    );

    it("refuses an app outside the grammar", () => {
      assert.throws(() => OpenTuiStatus.make("my app"));
    });
  });

  // `Shutdown.run` is what `OpenTuiProtocols.run` wraps `OpenTuiHost.run` in. Here the app is
  // a fake that reports, then ends as the renderer would: `destroy` calls `onDestroy`, then
  // the Subscriptions close.
  describe("how a run ends", () => {
    const endRun = Effect.fn("endRun")(function* (endedBy?: NodeJS.Signals) {
      const { service, subscribe, end, settle, seen } = yield* setup();
      const before = process.listeners("SIGHUP");
      yield* Shutdown.run(Shutdown.status(service), undefined, (onDestroy) =>
        Effect.gen(function* () {
          const working = yield* subscribe(Build.report({ state: "working" }));
          const done = yield* subscribe(Build.report({ state: "done", id: "lint" }));
          if (endedBy !== undefined) {
            for (const listener of process.listeners(endedBy)) {
              if (!before.includes(listener))
                (listener as (signal: NodeJS.Signals) => void)(endedBy);
            }
          }
          onDestroy();
          yield* end(working);
          yield* end(done);
          yield* settle;
        }),
      ).pipe(Effect.scoped);
      return seen();
    });

    it.effect(
      "a quit clears every record but the done and error ones, and reports them again",
      () =>
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* endRun(), [
            "working app=build",
            "done id=lint app=build",
            "clear",
            "done id=lint app=build",
          ]);
        }),
    );

    it.effect("SIGHUP writes nothing more", () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* endRun("SIGHUP"), [
          "working app=build",
          "done id=lint app=build",
        ]);
      }),
    );
  });
});
