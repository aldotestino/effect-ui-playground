/**
 * Program resume for Effect UI terminal apps: the terminal may run the program
 * again after it restarts (OSC 7577, see `Osc7577`), and the program picks up
 * where it left off.
 *
 * Describe what to bring back with a Schema, report it from the Model, and
 * restore it at startup:
 *
 *   const CounterResume = ProgramResume.make("counter", CounterProps)
 *
 *   subscriptions: ({ model }) => [CounterResume.report({ initialCount: model.count })]
 *
 *   ProgramResumeOpenTui.run(Counter, CounterResume.restore({}))
 *
 * The value is saved to a state file of this run, and the terminal is told to
 * run the program's own command (`self`) with `--resume <id>`. Started that
 * way, `restore` decodes the file with the same Schema. Without the flag, or
 * with a file that is gone or doesn't decode, it returns the fallback. So the
 * command line is the same short one whatever the state holds, and a trust
 * rule can name it: `<self> --resume <uuid>`.
 *
 * The record lasts while the Model returns the Subscription. When it goes
 * away and nothing replaces it, the record is cleared, so a Model that stops
 * asking (a session that ended, a quit in progress) is not resumed. Declare it
 * in one component, usually the root: the terminal keeps one record per
 * process, so the last report wins.
 */
import { Subscription } from "@effect/ui";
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
import * as Osc7577 from "./Osc7577.ts";

/** What is declared: the arguments after the program's own command, and where to run it. */
export interface Resume {
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string | undefined;
}

/** Reports and clears this process's resume record, and keeps the state it resumes with. */
export class ProgramResume extends Context.Service<
  ProgramResume,
  {
    /** Whether the terminal supports the protocol, so a view can say a session survives a restart. */
    readonly supported: boolean;
    /** This run's id, named by `--resume` in what it reports. */
    readonly instanceId: string;
    /** Reports `resume` now. When the Scope closes and nothing replaced it, the record is cleared. */
    readonly declare: (resume: Resume) => Effect.Effect<void, never, Scope.Scope>;
    /** Removes the record now, for a program the user ended. */
    readonly clear: Effect.Effect<void>;
    /** Reports the current declaration again, for a program that got its terminal back. */
    readonly refresh: Effect.Effect<void>;
    /** The state `name` saved in the run this one resumes, as text. */
    readonly load: (name: string) => Effect.Effect<Option.Option<string>>;
    /** Saves the state `name` resumes with, as text. */
    readonly save: (name: string, text: string) => Effect.Effect<void>;
    /** Deletes the state files of this run, for a program the user ended. */
    readonly forget: Effect.Effect<void>;
  }
>()("@app/program-resume/ProgramResume") {}

/** Options for {@link layer}. */
export interface Options {
  /** The terminal's token, from {@link takeToken}. Without one nothing is reported or saved. */
  readonly token: string | undefined;
  /** Writes a sequence to the terminal, in order with the rest of its output. */
  readonly write: (sequence: string) => void;
  /** The program's own command. Defaults to {@link selfCommand}. */
  readonly self?: ReadonlyArray<string> | undefined;
  /** The arguments the program was started with, read for `--resume`. Defaults to this process's. */
  readonly argv?: ReadonlyArray<string> | undefined;
  /** The owning process. Defaults to this one. */
  readonly pid?: number | undefined;
  /** How long a dropped declaration waits for a replacement before the record is cleared. */
  readonly grace?: Duration.Input | undefined;
  /** How long a state file is kept after it was last saved or loaded. */
  readonly keepState?: Duration.Input | undefined;
}

/** The flag a resumed program is started with, followed by its run's id. */
export const resumeFlag = "--resume";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The id after `--resume`, if `argv` has one. It names a file, so only a UUID counts. */
export const launchId = (argv: ReadonlyArray<string>): Option.Option<string> => {
  const at = argv.findIndex((arg) => arg === resumeFlag || arg.startsWith(`${resumeFlag}=`));
  const flag = argv[at];
  const id =
    flag === undefined
      ? undefined
      : flag === resumeFlag
        ? argv[at + 1]
        : flag.slice(resumeFlag.length + 1);
  return id !== undefined && uuid.test(id) ? Option.some(id) : Option.none();
};

/**
 * Reads the terminal's token and removes it from `env`, so that the programs
 * this one starts can't report in its place. Returns `undefined` when the
 * terminal set none, or one the spec doesn't allow.
 */
export const takeToken = (env: NodeJS.ProcessEnv = process.env): string | undefined => {
  const token = env[Osc7577.tokenVariable];
  delete env[Osc7577.tokenVariable];
  return token !== undefined && Osc7577.isToken(token) ? token : undefined;
};

/**
 * This process's command: the runtime, its flags and the entry script, all as
 * started. Node gives the absolute paths of the runtime and the script, so
 * the command runs from any directory. A compiled executable passes its own
 * name as `self` instead.
 */
export const selfCommand = (): ReadonlyArray<string> => {
  const script = process.argv[1];
  return script === undefined
    ? [process.execPath, ...process.execArgv]
    : [process.execPath, ...process.execArgv, script];
};

const disabled: Context.Service.Shape<typeof ProgramResume> = {
  supported: false,
  instanceId: "",
  declare: () => Effect.void,
  clear: Effect.void,
  refresh: Effect.void,
  load: () => Effect.succeed(Option.none()),
  save: () => Effect.void,
  forget: Effect.void,
};

/** A `ProgramResume` that reports, saves and restores nothing, for tests and hosts without a terminal. */
export const layerDisabled: Layer.Layer<ProgramResume> = Layer.succeed(ProgramResume, disabled);

/**
 * Provides `ProgramResume` over a terminal output. State files go in the
 * state directory `UserDirectories` gives each name, below `resume/`.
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
      const resumed = launchId(options.argv ?? process.argv.slice(2));
      const pid = options.pid ?? process.pid;
      const self = options.self ?? selfCommand();
      const grace = options.grace ?? Duration.millis(100);
      const keepState = Duration.toMillis(
        Duration.fromInputUnsafe(options.keepState ?? Duration.days(30)),
      );

      // --- The record -------------------------------------------------------

      let ids = 0;
      let current: { readonly id: number; readonly resume: Resume } | undefined;
      let pendingClear: Fiber.Fiber<void> | undefined;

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
      const sendClear = (): void => {
        if (token !== undefined) write(Osc7577.clear(now(), token));
      };
      // A command that can't be reported clears the record, so an older one isn't resumed instead.
      const sendReport = (resume: Resume): Effect.Effect<void> => {
        if (token === undefined) return Effect.void;
        const built = Osc7577.report(
          now(),
          { argv: [...self, ...resume.args], cwd: resume.cwd },
          token,
        );
        if (Result.isSuccess(built)) return Effect.sync(() => write(built.success));
        sendClear();
        return Effect.logWarning(`Not reported for resume: ${built.failure.reason}`);
      };

      // --- The state files ----------------------------------------------------

      const lock = yield* Semaphore.make(1);
      const latest = new Map<string, string>();
      const swept = new Set<string>();
      const saved = new Set<string>();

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

      const service: Context.Service.Shape<typeof ProgramResume> = {
        supported: token !== undefined,
        instanceId,
        declare: (resume) =>
          Effect.acquireRelease(
            Effect.suspend(() => {
              cancelPendingClear();
              const id = ++ids;
              current = { id, resume };
              return Effect.as(sendReport(resume), id);
            }),
            (id) =>
              Effect.suspend(() => {
                if (current?.id !== id) return Effect.void;
                current = undefined;
                // A Subscription whose deps changed closes before its replacement starts.
                // Waiting a moment lets the replacement report instead of a clear and a report.
                return Effect.sleep(grace).pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      pendingClear = undefined;
                      sendClear();
                    }),
                  ),
                  Effect.forkIn(scope),
                  Effect.flatMap((fiber) =>
                    Effect.sync(() => {
                      pendingClear = fiber;
                    }),
                  ),
                );
              }),
          ),
        clear: Effect.sync(() => {
          cancelPendingClear();
          current = undefined;
          sendClear();
        }),
        refresh: Effect.suspend(() =>
          current === undefined ? Effect.void : sendReport(current.resume),
        ),

        load: (name) =>
          Option.match(resumed, {
            onNone: () => Effect.succeed(Option.none()),
            onSome: Effect.fn("load")(
              function* (id: string) {
                const file = fileOf(yield* directoryOf(name), id);
                if (!(yield* fs.exists(file))) return Option.none<string>();
                const text = yield* fs.readFileString(file);
                // Loading counts as use, so a run resumed after a long break keeps its file.
                const seconds = clock.currentTimeMillisUnsafe() / 1000;
                yield* fs.utimes(file, seconds, seconds);
                return Option.some(text);
              },
              quietly(`loading ${name}`, Option.none<string>()),
            ),
          }),

        save: (name, text) => {
          if (token === undefined) return Effect.void;
          latest.set(name, text);
          // One write at a time, of the newest text, so an older save can never land last.
          return lock.withPermit(
            Effect.gen(function* () {
              const next = latest.get(name);
              if (next === undefined) return;
              latest.delete(name);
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
              saved.add(file);
            }).pipe(quietly<void>(`saving ${name}`, undefined)),
          );
        },

        forget: lock.withPermit(
          Effect.gen(function* () {
            for (const file of saved) yield* fs.remove(file, { force: true });
            saved.clear();
          }).pipe(quietly<void>("deleting this run's files", undefined)),
        ),
      };
      return service;
    }),
  );

// --- What components use ------------------------------------------------------

/** State a program resumes with, described by a Schema. Made with {@link make}. */
export interface Resumable<A> {
  readonly name: string;
  /**
   * Declares that the terminal should resume this program with `value`, for
   * as long as the Model returns this Subscription. Each new value is saved
   * and reported.
   */
  readonly report: (value: A) => Subscription.Subscription<never, ProgramResume>;
  /** The value this run was resumed with, or `fallback` when it wasn't, or the value is gone. */
  readonly restore: (fallback: A) => Effect.Effect<A, never, ProgramResume>;
}

/**
 * Describes the state a program resumes with. `name` names its state
 * directory, so use the program's name. The Schema encodes the value to JSON
 * and decodes it back, so a restored value is always a valid one.
 */
export const make = <A, I>(name: string, schema: Schema.Codec<A, I>): Resumable<A> => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new Error(`ProgramResume.make: ${JSON.stringify(name)} can't name a directory`);
  }
  const json = Schema.fromJsonString(schema);
  const encode = Schema.encodeSync(json);
  const decode = Schema.decodeUnknownOption(json);
  return {
    name,
    report: (value) =>
      // The encoded value keys the Subscription, so each change saves and reports again.
      Subscription.make(`ProgramResume/${name}`, encode(value), (text) =>
        Stream.unwrap(
          ProgramResume.use((service) =>
            service
              .save(name, text)
              .pipe(
                Effect.andThen(service.declare({ args: [resumeFlag, service.instanceId] })),
                Effect.as(Stream.never),
              ),
          ),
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

/**
 * Declares a command by hand: the terminal resumes this program with `args`
 * after its own command. For state, prefer {@link make}, which saves it and
 * reports a fixed command.
 */
export const report = (
  args: ReadonlyArray<string>,
  options?: { readonly cwd?: string | undefined },
): Subscription.Subscription<never, ProgramResume> => {
  const resume: Resume = { args, cwd: options?.cwd };
  return Subscription.make("ProgramResume", [options?.cwd ?? null, ...args], () =>
    Stream.unwrap(ProgramResume.use((service) => Effect.as(service.declare(resume), Stream.never))),
  );
};
