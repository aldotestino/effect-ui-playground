/**
 * Program resume for `@effect/ui-opentui` apps: a terminal that supports the
 * Program Resume Protocol (OSC 7577) can run the app again after it restarts,
 * and the app picks up where it left off.
 *
 * Describe what to bring back with a Schema, report it from the Model, and
 * restore it at startup:
 *
 *   const CounterResume = OpenTuiResume.make("counter", CounterProps)
 *
 *   subscriptions: ({ model }) => [CounterResume.report({ initialCount: model.count })]
 *
 *   OpenTuiResume.run(Counter, CounterResume.restore({})).pipe(
 *     Effect.provide(NodeServices.layer),
 *     NodeRuntime.runMain,
 *   )
 *
 * Each value is saved to a state file of this run, and the terminal is told
 * to run the program's own command (`self`) with `--resume <id>`. Started that
 * way, `restore` decodes the file with the same Schema. Without the flag, or
 * with a file that is gone or doesn't decode, it returns the fallback. So the
 * command is the same short one whatever the state holds, and a terminal's
 * trust rule can name it: `<self> --resume <uuid>`.
 *
 * The record lasts while some component returns a `report`. When the last
 * `report` of a name goes away and nothing replaces it, that name's file is
 * deleted, so a Model that stops asking (a session that ended, a quit in
 * progress) is not resumed with it. When no `report` is left at all, the
 * record is cleared too.
 *
 * How the app ends decides the rest:
 *
 * - The terminal goes away (SIGHUP, SIGTERM, SIGPIPE): the record and the
 *   files stay. That is the restart they exist for.
 * - Anything else (Ctrl+C, `OpenTuiCommand.quit()`, SIGINT, a failure): the
 *   record is cleared and this run's files are deleted, so the terminal
 *   doesn't bring back a program that ended.
 *
 * @stability experimental
 */
import { Subscription } from "@effect/ui";
import type * as Component from "@effect/ui/Component";
import type * as View from "@effect/ui/View";
import type { OpenTui } from "@effect/ui-opentui";
import { OpenTuiHost } from "@effect/ui-opentui";
import { NativeSession } from "@opentui/core";
import {
  Clock,
  Context,
  Duration,
  Effect,
  FileSystem,
  type Fiber,
  Layer,
  Option,
  Path,
  PlatformError,
  Result,
  Schema,
  type Scope,
  Semaphore,
  Stream,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { UserDirectories } from "effect/persistence";
import * as Osc7577 from "./internal/osc7577.ts";
import * as Process from "./internal/process.ts";
import * as Shutdown from "./internal/shutdown.ts";

// --- The service ----------------------------------------------------------------

/**
 * This process's resume record and the state it resumes with. Provided by
 * {@link run}, or by {@link layer} for a host of your own.
 *
 * @category services
 */
export class ProgramResume extends Context.Service<
  ProgramResume,
  {
    /** Whether the terminal supports the protocol, so a view can say a session survives a restart. */
    readonly supported: boolean;
    /**
     * Saves `text` as the state `name` resumes with, then reports this run.
     * When the Scope closes and no other hold is open, the record is cleared.
     */
    readonly hold: (name: string, text: string) => Effect.Effect<void, never, Scope.Scope>;
    /** The state `name` saved in the run this one resumes, as text. */
    readonly load: (name: string) => Effect.Effect<Option.Option<string>>;
    /**
     * Removes the record now, for a program that ended. Later holds report
     * nothing. Does nothing after `keep`.
     */
    readonly clear: Effect.Effect<void>;
    /** Reports again, for a program that got its terminal back. */
    readonly refresh: Effect.Effect<void>;
    /** Deletes this run's state files, for a program that ended. Does nothing after `keep`. */
    readonly forget: Effect.Effect<void>;
    /**
     * Keeps the record and the files as they are, for a program whose terminal
     * went away: holds that end from now on clear and delete nothing, and
     * `clear` and `forget` do nothing.
     */
    readonly keep: Effect.Effect<void>;
  }
>()("@app/ui-opentui-resume/OpenTuiResume/ProgramResume") {}

/**
 * Options for {@link layer}.
 *
 * @category models
 */
export interface Options {
  /** The terminal's token. Without one nothing is reported or saved, and a resumed run still restores. */
  readonly token: string | undefined;
  /** Writes a sequence to the terminal, in order with the rest of its output. */
  readonly write: (sequence: string) => void;
  /** The program's own command. Defaults to the runtime, its flags and the entry script. */
  readonly self?: ReadonlyArray<string> | undefined;
  /** The arguments the program was started with, read for `--resume`. Defaults to this process's. */
  readonly argv?: ReadonlyArray<string> | undefined;
  /** The owning process. Defaults to this one. */
  readonly pid?: number | undefined;
  /** How long the record outlives its last hold, waiting for a replacement, before it is cleared. */
  readonly grace?: Duration.Input | undefined;
  /** How long a state file is kept after it was last saved or loaded. */
  readonly keepState?: Duration.Input | undefined;
}

/**
 * Provides `ProgramResume` over a terminal output. State files go in the
 * state directory `UserDirectories` gives each name, below `resume/`.
 *
 * @category layers
 */
export const layer = (
  options: Options,
): Layer.Layer<
  ProgramResume,
  never,
  FileSystem.FileSystem | Path.Path | UserDirectories.UserDirectories
> =>
  Layer.effect(
    ProgramResume,
    Effect.gen(function* () {
      const token = options.token;
      const clock = yield* Clock.Clock;
      const scope = yield* Effect.scope;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directories = yield* UserDirectories.UserDirectories;
      const instanceId = yield* SecureRandom.SecureRandom.use((random) => random.uuidV4()).pipe(
        Effect.provide(SecureRandom.layerWebCrypto),
      );
      const resumed = Process.launchId(options.argv ?? process.argv.slice(2));
      const pid = options.pid ?? process.pid;
      const command: Osc7577.ResumeCommand = {
        argv: [...(options.self ?? Process.selfCommand()), Process.resumeFlag, instanceId],
      };
      const grace = options.grace ?? Duration.millis(100);
      const keepState = Duration.toMillis(
        Duration.fromInputUnsafe(options.keepState ?? Duration.days(30)),
      );

      // --- The record -----------------------------------------------------------

      // Each open hold, by the name it holds.
      const holds = new Map<number, string>();
      let ids = 0;
      // "ended" after `clear`, "kept" after `keep`: from then on, ending holds changes nothing.
      let status: "live" | "ended" | "kept" = "live";
      let pendingClear: Fiber.Fiber<void> | undefined;
      const pendingDrops = new Map<string, Fiber.Fiber<void>>();

      const isHeld = (name: string): boolean => {
        for (const held of holds.values()) if (held === name) return true;
        return false;
      };

      const now = (): Osc7577.Stamp => ({
        pid,
        time: Math.floor(clock.currentTimeMillisUnsafe() / 1000),
      });
      const write = (sequence: string): void => {
        try {
          options.write(sequence);
        } catch {
          // A resume record is a hint: losing one never fails the app.
        }
      };
      const cancelPendingClear = (): void => {
        pendingClear?.interruptUnsafe();
        pendingClear = undefined;
      };
      const cancelPendingDrop = (name: string): void => {
        pendingDrops.get(name)?.interruptUnsafe();
        pendingDrops.delete(name);
      };
      const cancelPending = (): void => {
        cancelPendingClear();
        for (const fiber of pendingDrops.values()) fiber.interruptUnsafe();
        pendingDrops.clear();
      };
      const sendClear = (): void => {
        if (token !== undefined) write(Osc7577.clear(now(), token));
      };
      // A command that can't be reported clears the record, so an older one isn't resumed instead.
      const sendReport = (): Effect.Effect<void> => {
        if (token === undefined || status !== "live") return Effect.void;
        const built = Osc7577.report(now(), command, token);
        if (Result.isSuccess(built)) return Effect.sync(() => write(built.success));
        sendClear();
        return Effect.logWarning(`Not reported for resume: ${built.failure.reason}`);
      };
      // A Subscription whose value changed closes before its replacement starts.
      // Waiting a moment lets the replacement report instead of a clear and a report.
      const afterGrace = (effect: Effect.Effect<void>): Effect.Effect<Fiber.Fiber<void>> =>
        Effect.sleep(grace).pipe(Effect.andThen(effect), Effect.forkIn(scope));
      const release = Effect.fnUntraced(function* (id: number) {
        const name = holds.get(id);
        holds.delete(id);
        if (status !== "live") return;
        // A name nothing holds any more isn't resumed, even while other names keep the record.
        if (name !== undefined && !isHeld(name)) {
          cancelPendingDrop(name);
          const fiber = yield* afterGrace(
            Effect.suspend(() => {
              pendingDrops.delete(name);
              return status === "live" ? drop(name) : Effect.void;
            }),
          );
          pendingDrops.set(name, fiber);
        }
        if (holds.size === 0) {
          cancelPendingClear();
          pendingClear = yield* afterGrace(
            Effect.sync(() => {
              pendingClear = undefined;
              if (status === "live" && holds.size === 0) sendClear();
            }),
          );
        }
      });

      // --- The state files ------------------------------------------------------

      const lock = yield* Semaphore.make(1);
      const newest = new Map<string, string>();
      const swept = new Set<string>();
      // This run's file of each name it saved.
      const saved = new Map<string, string>();

      const directoryOf = (name: string) =>
        Effect.map(directories.state(name), (directory) => path.join(directory, "resume"));
      const fileOf = (directory: string, id: string) => path.join(directory, `${id}.json`);
      // State is a hint too: a file that can't be read or written is logged, never fatal.
      const quietly =
        <A>(what: string, fallback: A) =>
        (effect: Effect.Effect<A, PlatformError.PlatformError>): Effect.Effect<A> =>
          Effect.catchCause(effect, (cause) =>
            Effect.as(Effect.logWarning(`Resume state: ${what}`, cause), fallback),
          );

      // Files of runs that were never resumed, last saved or loaded longer ago than `keepState`.
      const sweep = Effect.fn("sweep")(
        function* (directory: string) {
          const cutoff = clock.currentTimeMillisUnsafe() - keepState;
          for (const entry of yield* fs.readDirectory(directory)) {
            if (!entry.endsWith(".json")) continue;
            const file = path.join(directory, entry);
            const info = yield* fs.stat(file);
            if (Option.exists(info.mtime, (mtime) => mtime.getTime() < cutoff))
              yield* fs.remove(file);
          }
        },
        quietly<void>("sweeping old files", undefined),
      );

      // One write at a time, of the newest text, so an older save can never land last.
      const save = (name: string, text: string): Effect.Effect<void> => {
        newest.set(name, text);
        return lock.withPermit(
          Effect.gen(function* () {
            const next = newest.get(name);
            if (next === undefined) return;
            newest.delete(name);
            const directory = yield* directoryOf(name);
            yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
            if (!swept.has(directory)) {
              swept.add(directory);
              yield* sweep(directory);
            }
            const file = fileOf(directory, instanceId);
            // Written aside and renamed, so a crash never leaves half a file to resume from.
            yield* fs.writeFileString(`${file}.tmp`, next, { mode: 0o600 });
            yield* fs.rename(`${file}.tmp`, file);
            saved.set(name, file);
          }).pipe(quietly<void>(`saving ${name}`, undefined)),
        );
      };

      // Deletes this run's file of `name`, unless a hold took the name back meanwhile.
      const drop = (name: string): Effect.Effect<void> =>
        lock.withPermit(
          Effect.gen(function* () {
            const file = saved.get(name);
            if (file === undefined || isHeld(name)) return;
            saved.delete(name);
            yield* fs.remove(file, { force: true });
          }).pipe(quietly<void>(`deleting ${name}`, undefined)),
        );

      const load = Effect.fn("load")(
        function* (name: string, id: string) {
          const file = fileOf(yield* directoryOf(name), id);
          if (!(yield* fs.exists(file))) return Option.none<string>();
          const text = yield* fs.readFileString(file);
          // Loading counts as use, so a run resumed after a long break keeps its file.
          const seconds = clock.currentTimeMillisUnsafe() / 1000;
          yield* fs.utimes(file, seconds, seconds);
          return Option.some(text);
        },
        (effect, name) => quietly(`loading ${name}`, Option.none<string>())(effect),
      );

      const service: Context.Service.Shape<typeof ProgramResume> = {
        supported: token !== undefined,
        hold: (name, text) =>
          token === undefined
            ? Effect.void
            : Effect.acquireRelease(
                Effect.gen(function* () {
                  cancelPendingClear();
                  cancelPendingDrop(name);
                  const id = ++ids;
                  holds.set(id, name);
                  // The file goes first, so the record never names a run whose state isn't there.
                  yield* save(name, text);
                  yield* sendReport();
                  return id;
                }),
                release,
              ),
        load: (name) =>
          Option.match(resumed, {
            onNone: () => Effect.succeed(Option.none()),
            onSome: (id) => load(name, id),
          }),
        clear: Effect.sync(() => {
          if (status === "kept") return;
          cancelPending();
          status = "ended";
          sendClear();
        }),
        refresh: Effect.suspend(() => (holds.size === 0 ? Effect.void : sendReport())),
        forget: lock.withPermit(
          Effect.gen(function* () {
            if (status === "kept") return;
            for (const file of saved.values()) yield* fs.remove(file, { force: true });
            saved.clear();
          }).pipe(quietly<void>("deleting this run's files", undefined)),
        ),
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
 * State a program resumes with, described by a Schema. Made with {@link make}.
 *
 * @category models
 */
export interface Resumable<A> {
  /** Names the state's directory. */
  readonly name: string;
  /**
   * Declares that the terminal should resume this program with `value`, for
   * as long as the Model returns this Subscription. Each new value is saved
   * and reported.
   */
  readonly report: (value: A) => Subscription.Subscription<never, ProgramResume>;
  /** The value this run was resumed with, or `fallback` when it wasn't, or the value is gone. */
  readonly restore: (fallback: A) => Effect.Effect<A, never, ProgramResume>;
  /** The text a state file holds for `value`. */
  readonly encode: (value: A) => string;
  /** The value a state file's text holds, if it decodes. */
  readonly decode: (text: string) => Option.Option<A>;
}

/**
 * Describes the state a program resumes with. `name` names its state
 * directory, so use the program's name. The Schema encodes the value to JSON
 * and decodes it back, so a restored value is always a valid one.
 *
 * @category constructors
 */
export const make = <A, I>(name: string, schema: Schema.Codec<A, I>): Resumable<A> => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new Error(`OpenTuiResume.make: ${JSON.stringify(name)} can't name a directory`);
  }
  const json = Schema.fromJsonString(schema);
  const encode = Schema.encodeSync(json);
  const decode = Schema.decodeUnknownOption(json);
  return {
    name,
    encode,
    decode,
    report: (value) =>
      // The encoded value keys the Subscription, so each change saves and reports again.
      Subscription.make(`OpenTuiResume/${name}`, encode(value), (text) =>
        Stream.unwrap(
          ProgramResume.use((service) => Effect.as(service.hold(name, text), Stream.never)),
        ),
      ),
    restore: (fallback) =>
      ProgramResume.use((service) =>
        Effect.flatMap(service.load(name), (text) => {
          if (Option.isNone(text)) return Effect.succeed(fallback);
          const value = decode(text.value);
          return Option.isSome(value)
            ? Effect.succeed(value.value)
            : Effect.as(
                Effect.logWarning(`Resume state: ${name} doesn't decode, starting fresh`),
                fallback,
              );
        }),
      ),
  };
};

// --- Running an app -----------------------------------------------------------------

/**
 * Options for {@link run}: those of `OpenTuiHost.run`, and how this program is started.
 *
 * @category models
 */
export interface RunOptions<V extends View.Elements, RF, Events> extends OpenTuiHost.MountOptions<
  V,
  RF,
  Events
> {
  /** The program's own command, such as `["counter"]` for an executable on PATH. */
  readonly self?: ReadonlyArray<string> | undefined;
}

/**
 * Runs an OpenTUI application as `OpenTuiHost.run` does, with `ProgramResume`
 * provided. It needs a `FileSystem` and a `Path`, such as `NodeServices.layer`,
 * for the state files.
 *
 * Reports go through the renderer's own output queue, between frames, so a
 * report never lands in the middle of one. After a stop and continue
 * (SIGCONT) the app reports again, since another program may have replaced
 * the record meanwhile.
 *
 * @category constructors
 */
export const run = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RF = never,
  RP = never,
>(
  component: Component.Members<Name, Props, Model, Msg, Events, R, V, any> &
    OpenTuiHost.OpenTuiRoot<V>,
  props: Props | Effect.Effect<Props, never, RP>,
  options?: RunOptions<V, RF, Events>,
): Effect.Effect<
  void,
  never,
  Exclude<R | RF | RP, OpenTui.Host | ProgramResume> | FileSystem.FileSystem | Path.Path
> =>
  Effect.suspend((): Effect.Effect<void, never, any> => {
    const { self, ...mountOptions } = options ?? {};
    const config = mountOptions.renderer ?? {};
    // A session OpenTUI can't take is left to OpenTUI, and nothing is reported.
    const token = config.bufferedOutput === "memory" ? undefined : Process.takeToken();
    // The renderer takes this session over, and the reports share its output.
    const session =
      token === undefined ? undefined : new NativeSession(config.stdout ?? process.stdout);
    const encoder = new TextEncoder();
    const write = (sequence: string): void => {
      if (session?.open === true) session.write(encoder.encode(sequence));
    };
    return Effect.gen(function* () {
      const resume = yield* ProgramResume;
      yield* Shutdown.run(resume, config.exitSignals, (clear) =>
        OpenTuiHost.run(component, props, {
          ...mountOptions,
          renderer: {
            ...config,
            ...(session === undefined ? {} : { nativeSession: session }),
            // Runs inside `destroy()`, before the session closes, so the clear still goes out.
            onDestroy: () => {
              config.onDestroy?.();
              clear();
            },
          },
        }),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(layer({ token, write, self }).pipe(Layer.provide(UserDirectories.layer))),
      Effect.ensuring(
        Effect.sync(() => {
          // The renderer disposes a session it took. This covers one it never took.
          if (session !== undefined && !session.disposed) session.dispose();
        }),
      ),
    );
  }) as any;
