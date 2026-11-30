import { NodeServices } from "@effect/platform-node";
import { assert, describe, it, layer } from "@effect/vitest";
import {
  Context,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Result,
  Schema,
  Scope,
  Stream,
} from "effect";
import { Base64 } from "effect/encoding";
import { UserDirectories } from "effect/persistence";
import { TestClock } from "effect/testing";
import * as Osc7577 from "./Osc7577.ts";
import * as ProgramResume from "./ProgramResume.ts";

const token = "dummy-token-replace-me";
const self = ["/usr/local/bin/app"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// What each written sequence says: the command it reports, or "clear".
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
    .join(" ");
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
    ProgramResume.layer({
      token: "token" in options ? options.token : token,
      write: (sequence) => written.push(sequence),
      self,
      pid: 42,
      argv: options.argv ?? [],
    }).pipe(Layer.provide(Layer.succeed(UserDirectories.UserDirectories, directories))),
  );
  const service = Context.get(context, ProgramResume.ProgramResume);
  // Each declaration gets its own Scope, as each Subscription does.
  const declare = Effect.fn("declare")(function* (...args: ReadonlyArray<string>) {
    const scope = yield* Scope.make();
    yield* Scope.provide(service.declare({ args }), scope);
    return scope;
  });
  // Runs a Subscription as the runtime would, until its Scope closes.
  const subscribe = Effect.fn("subscribe")(function* (subscription: {
    readonly stream: Stream.Stream<never, never, ProgramResume.ProgramResume>;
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
  const seen = () => written.map(read);
  return { service, context, declare, subscribe, seen, files, root };
});

const CounterState = Schema.Struct({ count: Schema.Number });
const CounterResume = ProgramResume.make("counter", CounterState);

// Every test here runs on the real file system, in a temporary directory.
layer(NodeServices.layer)("ProgramResume", (it) => {
  describe("the record", () => {
    it.effect("reports the program's own command with the declared args", () =>
      Effect.gen(function* () {
        const { declare, seen } = yield* setup();
        yield* declare("--count", "3");
        assert.deepStrictEqual(seen(), ["/usr/local/bin/app --count 3"]);
      }),
    );

    it.effect("reports a replacement without clearing in between", () =>
      Effect.gen(function* () {
        const { declare, seen } = yield* setup();
        const first = yield* declare("a");
        yield* Scope.close(first, Exit.void);
        yield* declare("b");
        yield* TestClock.adjust("1 second");
        assert.deepStrictEqual(seen(), ["/usr/local/bin/app a", "/usr/local/bin/app b"]);
      }),
    );

    it.effect("clears once a dropped declaration has no replacement", () =>
      Effect.gen(function* () {
        const { declare, seen } = yield* setup();
        const scope = yield* declare("a");
        yield* Scope.close(scope, Exit.void);
        assert.deepStrictEqual(seen(), ["/usr/local/bin/app a"]);
        yield* TestClock.adjust("100 millis");
        assert.deepStrictEqual(seen(), ["/usr/local/bin/app a", "clear"]);
      }),
    );

    it.effect("ignores the end of a declaration that was replaced", () =>
      Effect.gen(function* () {
        const { declare, seen } = yield* setup();
        const first = yield* declare("a");
        yield* declare("b");
        yield* Scope.close(first, Exit.void);
        yield* TestClock.adjust("1 second");
        assert.deepStrictEqual(seen(), ["/usr/local/bin/app a", "/usr/local/bin/app b"]);
      }),
    );

    it.effect("clears instead of reporting a command a terminal would reject", () =>
      Effect.gen(function* () {
        const { declare, seen } = yield* setup();
        yield* declare("ok");
        yield* declare("line\nbreak");
        assert.deepStrictEqual(seen(), ["/usr/local/bin/app ok", "clear"]);
      }),
    );

    it.effect("clears and refreshes on request", () =>
      Effect.gen(function* () {
        const { service, declare, seen } = yield* setup();
        yield* declare("a");
        yield* service.refresh;
        yield* service.clear;
        // Nothing is declared after a clear, so a refresh has nothing to send.
        yield* service.refresh;
        assert.deepStrictEqual(seen(), ["/usr/local/bin/app a", "/usr/local/bin/app a", "clear"]);
      }),
    );
  });

  describe("make", () => {
    it.effect("saves the value and reports --resume with this run's id", () =>
      Effect.gen(function* () {
        const { service, subscribe, seen, files } = yield* setup();
        yield* subscribe(CounterResume.report({ count: -3 }));
        assert.match(service.instanceId, uuid);
        assert.deepStrictEqual(seen(), [`/usr/local/bin/app --resume ${service.instanceId}`]);
        assert.deepStrictEqual(yield* files("counter"), [`${service.instanceId}.json`]);
      }),
    );

    it.effect("restores the value in the run started with --resume", () =>
      Effect.gen(function* () {
        const first = yield* setup();
        yield* first.subscribe(CounterResume.report({ count: -3 }));
        const resumed = yield* setup({
          root: first.root,
          argv: ["--resume", first.service.instanceId],
        });
        const value = yield* CounterResume.restore({ count: 0 }).pipe(
          Effect.provideContext(resumed.context),
        );
        assert.deepStrictEqual(value, { count: -3 });
        // A resumed run saves under an id of its own.
        assert.notStrictEqual(resumed.service.instanceId, first.service.instanceId);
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
        const { service, subscribe, files } = yield* setup({ root });
        yield* subscribe(CounterResume.report({ count: 2 }));
        assert.deepStrictEqual(yield* files("counter"), [`${service.instanceId}.json`]);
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
});

describe("ProgramResume arguments", () => {
  it("reads only a UUID after --resume", () => {
    const id = "015d3962-6f9e-45c3-92bc-c7cef5068215";
    assert.deepStrictEqual(ProgramResume.launchId(["--resume", id]), Option.some(id));
    assert.deepStrictEqual(ProgramResume.launchId([`--resume=${id}`]), Option.some(id));
    assert.deepStrictEqual(ProgramResume.launchId(["--resume", "../../.ssh/id"]), Option.none());
    assert.deepStrictEqual(ProgramResume.launchId(["--resume"]), Option.none());
    assert.deepStrictEqual(ProgramResume.launchId([]), Option.none());
  });

  it("takes a valid token out of the environment", () => {
    const env: NodeJS.ProcessEnv = { [Osc7577.tokenVariable]: token, HOME: "/home/user" };
    assert.strictEqual(ProgramResume.takeToken(env), token);
    assert.deepStrictEqual(env, { HOME: "/home/user" });

    const invalid: NodeJS.ProcessEnv = { [Osc7577.tokenVariable]: "short" };
    assert.isUndefined(ProgramResume.takeToken(invalid));
    assert.deepStrictEqual(invalid, {});
  });
});
