import { NodeServices } from "@effect/platform-node";
import { assert, describe, layer } from "@effect/vitest";
import {
  Context,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Path,
  Result,
  Schema,
  Scope,
  Stream,
} from "effect";
import { Base64 } from "effect/encoding";
import { UserDirectories } from "effect/persistence";
import { TestClock } from "effect/testing";
import * as Osc7577 from "./internal/osc7577.ts";
import * as Shutdown from "./internal/shutdown.ts";
import * as OpenTuiResume from "./OpenTuiResume.ts";

const token = "dummy-token-replace-me";
const self = ["/usr/local/bin/app"];

// What each written sequence says: "clear", or the command it reports with the id as <id>.
const read = (sequence: string): string => {
  // oxlint-disable-next-line eslint/no-control-regex
  const body = /^\x1b\]7577;(.*):mac=([0-9a-f]{64})\x1b\\$/.exec(sequence);
  assert.isNotNull(body);
  const [, rest = "", mac] = body ?? [];
  assert.strictEqual(mac, Osc7577.mac(rest, token));
  if (rest.endsWith(":clear=1")) return "clear";
  const argv = /:argv=([^:]*)/.exec(rest)?.[1] ?? "";
  return argv
    .split(",")
    .map((arg) => Result.getOrThrow(Base64.decodeString(arg)))
    .join(" ")
    .replace(/[0-9a-f-]{36}$/, "<id>");
};

interface SetupOptions {
  readonly token?: string | undefined;
  readonly argv?: ReadonlyArray<string>;
  readonly root?: string;
}

// A service whose state directories are under a temporary root.
const setup = Effect.fn("setup")(function* (options: SetupOptions = {}) {
  // The test clock starts at the epoch, which no report can carry.
  yield* TestClock.setTime(1795543200_000);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = options.root ?? (yield* fs.makeTempDirectoryScoped());
  const written: Array<string> = [];
  const directories = UserDirectories.UserDirectories.of({
    ...UserDirectories.make(),
    state: Effect.fn("state")((name: string) => Effect.succeed(path.join(root, name))),
  });
  const context = yield* Layer.build(
    OpenTuiResume.layer({
      token: "token" in options ? options.token : token,
      write: (sequence) => written.push(sequence),
      self,
      pid: 42,
      argv: options.argv ?? [],
    }).pipe(Layer.provide(Layer.succeed(UserDirectories.UserDirectories, directories))),
  );
  const service = Context.get(context, OpenTuiResume.ProgramResume);
  // Each hold gets its own Scope, as each Subscription does.
  const hold = Effect.fn("hold")(function* (name: string, text: string) {
    const scope = yield* Scope.make();
    yield* Scope.provide(service.hold(name, text), scope);
    return scope;
  });
  // Runs a Subscription as the runtime would, until its Scope closes.
  const subscribe = Effect.fn("subscribe")(function* (subscription: {
    readonly stream: Stream.Stream<never, never, OpenTuiResume.ProgramResume>;
  }) {
    const scope = yield* Scope.make();
    const before = written.length;
    const fiber = yield* Stream.runDrain(subscription.stream).pipe(
      Effect.provideContext(context),
      Effect.forkIn(scope),
    );
    // The file is saved before the record is reported, so a new report means the file is there.
    // Without a token nothing is reported, so give up waiting after a moment of real time.
    for (
      let tries = 0;
      tries < 40 && written.length === before && fiber.pollUnsafe() === undefined;
      tries++
    ) {
      yield* TestClock.withLive(Effect.sleep("5 millis"));
    }
    return scope;
  });
  const files = (name: string) =>
    Effect.orElseSucceed(fs.readDirectory(path.join(root, name, "resume")), () => []);
  const fileOf = (name: string) =>
    Effect.map(files(name), (entries) => entries.map((entry) => entry.replace(/\.json$/, "")));
  const seen = () => written.map(read);
  // A delete after the grace runs on its own fiber, on the real file system, so the files
  // are read after a moment of real time, whether one is expected to go or to stay.
  const settledFiles = (name: string) =>
    Effect.andThen(TestClock.withLive(Effect.sleep("50 millis")), files(name));
  return { service, context, hold, subscribe, seen, files, settledFiles, fileOf, root };
});

const CounterState = Schema.Struct({ count: Schema.Number });
const CounterResume = OpenTuiResume.make("counter", CounterState);
const text = (count: number) => CounterResume.encode({ count });

// Every test here runs on the real file system, in a temporary directory.
layer(NodeServices.layer)("OpenTuiResume", (it) => {
  describe("the record", () => {
    it.effect("reports the program's own command with --resume and this run's id", () =>
      Effect.gen(function* () {
        const { hold, seen } = yield* setup();
        yield* hold("counter", text(3));
        assert.deepStrictEqual(seen(), ["/usr/local/bin/app --resume <id>"]);
      }),
    );

    it.effect("reports a replacement without clearing in between", () =>
      Effect.gen(function* () {
        const { hold, seen } = yield* setup();
        const first = yield* hold("counter", text(1));
        yield* Scope.close(first, Exit.void);
        yield* hold("counter", text(2));
        yield* TestClock.adjust("1 second");
        assert.deepStrictEqual(seen(), [
          "/usr/local/bin/app --resume <id>",
          "/usr/local/bin/app --resume <id>",
        ]);
      }),
    );

    it.effect("clears once the last hold ends with no replacement", () =>
      Effect.gen(function* () {
        const { hold, seen } = yield* setup();
        const counter = yield* hold("counter", text(1));
        const other = yield* hold("other", `"x"`);
        yield* Scope.close(counter, Exit.void);
        yield* TestClock.adjust("1 second");
        // Another hold is still open, so the record stays.
        assert.notInclude(seen(), "clear");
        yield* Scope.close(other, Exit.void);
        yield* TestClock.adjust("100 millis");
        assert.strictEqual(seen().at(-1), "clear");
      }),
    );

    it.effect(
      "deletes a name's file once nothing holds it, while another name keeps the record",
      () =>
        Effect.gen(function* () {
          const { hold, seen, settledFiles } = yield* setup();
          const counter = yield* hold("counter", text(1));
          yield* hold("other", `"x"`);
          yield* Scope.close(counter, Exit.void);
          yield* TestClock.adjust("1 second");
          assert.deepStrictEqual(yield* settledFiles("counter"), []);
          assert.strictEqual((yield* settledFiles("other")).length, 1);
          assert.notInclude(seen(), "clear");
        }),
    );

    it.effect("keeps a name's file when a replacement holds it within the grace", () =>
      Effect.gen(function* () {
        const { hold, settledFiles } = yield* setup();
        const first = yield* hold("counter", text(1));
        yield* Scope.close(first, Exit.void);
        yield* hold("counter", text(2));
        yield* TestClock.adjust("1 second");
        assert.strictEqual((yield* settledFiles("counter")).length, 1);
      }),
    );

    it.effect("changes nothing once kept: no clear, and the files stay", () =>
      Effect.gen(function* () {
        const { service, hold, seen, settledFiles } = yield* setup();
        const counter = yield* hold("counter", text(1));
        yield* service.keep;
        yield* Scope.close(counter, Exit.void);
        yield* TestClock.adjust("1 second");
        yield* service.clear;
        yield* service.forget;
        assert.deepStrictEqual(seen(), ["/usr/local/bin/app --resume <id>"]);
        assert.strictEqual((yield* settledFiles("counter")).length, 1);
      }),
    );

    it.effect("clears instead of reporting a command a terminal would reject", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();
        const written: Array<string> = [];
        const context = yield* Layer.build(
          OpenTuiResume.layer({
            token,
            write: (sequence) => written.push(sequence),
            self: ["./relative"],
            pid: 42,
            argv: [],
          }).pipe(
            Layer.provide(
              Layer.succeed(UserDirectories.UserDirectories, {
                ...UserDirectories.make(),
                state: Effect.fn("state")((name: string) => Effect.succeed(`${root}/${name}`)),
              }),
            ),
          ),
        );
        yield* TestClock.setTime(1795543200_000);
        yield* Context.get(context, OpenTuiResume.ProgramResume).hold("counter", text(1));
        assert.deepStrictEqual(written.map(read), ["clear"]);
      }),
    );

    it.effect("reports again on refresh, and nothing once the program ended", () =>
      Effect.gen(function* () {
        const { service, hold, seen } = yield* setup();
        yield* hold("counter", text(1));
        yield* service.refresh;
        yield* service.clear;
        yield* service.refresh;
        yield* hold("counter", text(2));
        assert.deepStrictEqual(seen(), [
          "/usr/local/bin/app --resume <id>",
          "/usr/local/bin/app --resume <id>",
          "clear",
        ]);
      }),
    );
  });

  describe("make", () => {
    it.effect("saves the value under this run's id", () =>
      Effect.gen(function* () {
        const { subscribe, fileOf, root } = yield* setup();
        yield* subscribe(CounterResume.report({ count: -3 }));
        const [id] = yield* fileOf("counter");
        const fs = yield* FileSystem.FileSystem;
        assert.strictEqual(
          yield* fs.readFileString(`${root}/counter/resume/${id}.json`),
          `{"count":-3}`,
        );
      }),
    );

    it.effect("restores the value in the run started with --resume", () =>
      Effect.gen(function* () {
        const first = yield* setup();
        yield* first.subscribe(CounterResume.report({ count: -3 }));
        const [id = ""] = yield* first.fileOf("counter");
        const resumed = yield* setup({ root: first.root, argv: ["--resume", id] });
        const value = yield* CounterResume.restore({ count: 0 }).pipe(
          Effect.provideContext(resumed.context),
        );
        assert.deepStrictEqual(value, { count: -3 });
      }),
    );

    it.effect("falls back without --resume, without a file, or with one that doesn't decode", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const restore = (options: SetupOptions) =>
          Effect.flatMap(setup(options), ({ context }) =>
            CounterResume.restore({ count: 7 }).pipe(Effect.provideContext(context)),
          );
        const id = "015d3962-6f9e-45c3-92bc-c7cef5068215";
        const root = yield* fs.makeTempDirectoryScoped();
        assert.deepStrictEqual(yield* restore({ root }), { count: 7 });
        assert.deepStrictEqual(yield* restore({ root, argv: ["--resume", id] }), { count: 7 });
        yield* fs.makeDirectory(path.join(root, "counter", "resume"), { recursive: true });
        yield* fs.writeFileString(
          path.join(root, "counter", "resume", `${id}.json`),
          `{"count":"seven"}`,
        );
        assert.deepStrictEqual(yield* restore({ root, argv: [`--resume=${id}`] }), { count: 7 });
      }),
    );

    it.effect("forgets this run's files", () =>
      Effect.gen(function* () {
        const { service, subscribe, files } = yield* setup();
        yield* subscribe(CounterResume.report({ count: 1 }));
        yield* service.forget;
        assert.deepStrictEqual(yield* files("counter"), []);
      }),
    );

    it.effect("removes files not saved or loaded for 30 days", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const directory = path.join(root, "counter", "resume");
        yield* fs.makeDirectory(directory, { recursive: true });
        const old = path.join(directory, "015d3962-6f9e-45c3-92bc-c7cef5068215.json");
        yield* fs.writeFileString(old, `{"count":1}`);
        const longAgo = (1795543200_000 - 31 * 24 * 60 * 60 * 1000) / 1000;
        yield* fs.utimes(old, longAgo, longAgo);
        const { subscribe, fileOf } = yield* setup({ root });
        yield* subscribe(CounterResume.report({ count: 2 }));
        const left = yield* fileOf("counter");
        assert.strictEqual(left.length, 1);
        assert.notStrictEqual(left[0], "015d3962-6f9e-45c3-92bc-c7cef5068215");
      }),
    );

    it.effect("saves and reports nothing without a token", () =>
      Effect.gen(function* () {
        const { service, subscribe, seen, files } = yield* setup({ token: undefined });
        yield* subscribe(CounterResume.report({ count: 1 }));
        assert.isFalse(service.supported);
        assert.deepStrictEqual(seen(), []);
        assert.deepStrictEqual(yield* files("counter"), []);
      }),
    );
  });

  // `Shutdown.run` is what `OpenTuiProtocols.run` wraps `OpenTuiHost.run` in. Here the app is a fake that
  // reports, then ends as the renderer would: `destroy` calls `onDestroy`, then the
  // Subscriptions close.
  describe("how a run ends", () => {
    // Calls only the listeners added since `before`, so the test runner's own never see it.
    const deliver = (signal: NodeJS.Signals, before: ReadonlyArray<Function>) => {
      for (const listener of process.listeners(signal)) {
        if (!before.includes(listener)) (listener as (signal: NodeJS.Signals) => void)(signal);
      }
    };
    const signals: ReadonlyArray<NodeJS.Signals> = ["SIGHUP", "SIGTERM", "SIGPIPE", "SIGCONT"];

    const endRun = Effect.fn("endRun")(function* (options: {
      readonly exitSignals?: ReadonlyArray<NodeJS.Signals> | undefined;
      // What happens while the app runs, before it ends.
      readonly during?: (signal: (signal: NodeJS.Signals) => void) => void;
      // How it ends: a signal the renderer exits on, or a quit when absent.
      readonly endedBy?: NodeJS.Signals;
      readonly fails?: boolean;
    }) {
      const { service, subscribe, seen, settledFiles } = yield* setup();
      const before = new Map(signals.map((signal) => [signal, process.listeners(signal)]));
      const signal = (name: NodeJS.Signals) => deliver(name, before.get(name) ?? []);
      const exit = yield* Shutdown.run(Shutdown.resume(service), options.exitSignals, (onDestroy) =>
        Effect.gen(function* () {
          const reporting = yield* subscribe(CounterResume.report({ count: 5 }));
          options.during?.(signal);
          if (options.endedBy !== undefined) signal(options.endedBy);
          onDestroy();
          yield* Scope.close(reporting, Exit.void);
          yield* TestClock.adjust("1 second");
          if (options.fails === true) return yield* Effect.die("boom");
        }),
      ).pipe(Effect.scoped, Effect.exit);
      const leftover = signals.filter(
        (name) => process.listeners(name).length !== (before.get(name) ?? []).length,
      );
      return { exit, seen: seen(), files: yield* settledFiles("counter"), leftover };
    });

    const report = "/usr/local/bin/app --resume <id>";

    it.effect("a quit clears the record and deletes the file", () =>
      Effect.gen(function* () {
        const ended = yield* endRun({});
        assert.deepStrictEqual(ended.seen, [report, "clear"]);
        assert.deepStrictEqual(ended.files, []);
        assert.deepStrictEqual(ended.leftover, []);
      }),
    );

    it.effect("a failure clears the record and deletes the file", () =>
      Effect.gen(function* () {
        const ended = yield* endRun({ fails: true });
        assert.isTrue(Exit.isFailure(ended.exit));
        assert.deepStrictEqual(ended.seen, [report, "clear"]);
        assert.deepStrictEqual(ended.files, []);
      }),
    );

    for (const signal of ["SIGHUP", "SIGTERM", "SIGPIPE"] as const) {
      it.effect(`${signal} keeps the record and the file`, () =>
        Effect.gen(function* () {
          const ended = yield* endRun({ endedBy: signal });
          assert.deepStrictEqual(ended.seen, [report]);
          assert.strictEqual(ended.files.length, 1);
          assert.deepStrictEqual(ended.leftover, []);
        }),
      );
    }

    it.effect("SIGTERM keeps the record even when the renderer doesn't exit on it", () =>
      Effect.gen(function* () {
        const ended = yield* endRun({ exitSignals: [], endedBy: "SIGTERM" });
        assert.deepStrictEqual(ended.seen, [report]);
        assert.strictEqual(ended.files.length, 1);
      }),
    );

    it.effect("a SIGHUP the renderer doesn't exit on is left alone, so a later quit clears", () =>
      Effect.gen(function* () {
        const ended = yield* endRun({
          exitSignals: ["SIGINT"],
          during: (signal) => signal("SIGHUP"),
        });
        assert.deepStrictEqual(ended.seen, [report, "clear"]);
        assert.deepStrictEqual(ended.files, []);
        assert.deepStrictEqual(ended.leftover, []);
      }),
    );

    it.effect("SIGCONT reports again", () =>
      Effect.gen(function* () {
        const ended = yield* endRun({ during: (signal) => signal("SIGCONT") });
        assert.deepStrictEqual(ended.seen, [report, report, "clear"]);
      }),
    );
  });
});
