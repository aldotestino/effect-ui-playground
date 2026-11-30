/**
 * Runs an OpenTUI app with program resume: a drop-in for `OpenTuiHost.run`
 * that provides `ProgramResume`. It needs a `FileSystem` and a `Path`, such as
 * `NodeServices.layer`, for the state files.
 *
 * Reports go through the renderer's own output queue, between frames, so a
 * report never lands in the middle of one. The app's `OpenTuiHost.run`
 * options pass through unchanged.
 *
 * How the app ends decides whether it is resumed:
 *
 * - The user quits (Ctrl+C, `OpenTuiCommand.quit()`) or the app fails: the
 *   record is cleared and this run's state files are deleted, so the terminal
 *   doesn't bring back a program the user ended.
 * - The terminal goes away (SIGHUP, SIGTERM and the other signals OpenTUI
 *   exits on): the record and the files stay. That is the restart they exist
 *   for.
 *
 * After a stop and continue (SIGCONT) the declaration is reported again,
 * since another program may have replaced the record meanwhile.
 */
import type { OpenTui } from "@effect/ui-opentui";
import { OpenTuiHost } from "@effect/ui-opentui";
import type * as Component from "@effect/ui/Component";
import type * as View from "@effect/ui/View";
import { NativeSession } from "@opentui/core";
import { Effect, type FileSystem, Layer, type Path } from "effect";
import { UserDirectories } from "effect/persistence";
import * as ProgramResume from "./ProgramResume.ts";

/** Options for {@link run}: those of `OpenTuiHost.run`, and how this program is started. */
export interface RunOptions<V extends View.Elements, RF, Events> extends OpenTuiHost.MountOptions<
  V,
  RF,
  Events
> {
  /** The program's own command, such as `["counter"]` for an executable on PATH. */
  readonly self?: ReadonlyArray<string> | undefined;
}

// The signals OpenTUI ends on by default.
const defaultExitSignals: ReadonlyArray<NodeJS.Signals> = [
  "SIGINT",
  "SIGTERM",
  "SIGQUIT",
  "SIGABRT",
  "SIGHUP",
  "SIGPIPE",
  "SIGBREAK",
  "SIGBUS",
];

// Prepended, so it runs before every listener already there. `NodeRuntime.runMain`'s
// interrupts the app synchronously, renderer included, before later listeners run.
const listen = (signals: ReadonlyArray<NodeJS.Signals>, listener: () => void) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      for (const signal of signals) process.prependListener(signal, listener);
    }),
    () =>
      Effect.sync(() => {
        for (const signal of signals) process.off(signal, listener);
      }),
  );

/**
 * Runs an OpenTUI application as `OpenTuiHost.run` does, with
 * `ProgramResume` provided. Without the terminal's token it reports and saves
 * nothing, and still restores a run started with `--resume`.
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
  | Exclude<R | RF | RP, OpenTui.Host | ProgramResume.ProgramResume>
  | FileSystem.FileSystem
  | Path.Path
> =>
  Effect.suspend((): Effect.Effect<void, never, any> => {
    const { self, ...mountOptions } = options ?? {};
    const config = mountOptions.renderer ?? {};
    // A session OpenTUI can't take is left to OpenTUI, and nothing is reported.
    const token = config.bufferedOutput === "memory" ? undefined : ProgramResume.takeToken();
    // The renderer takes this session over, and the reports share its output.
    const session =
      token === undefined ? undefined : new NativeSession(config.stdout ?? process.stdout);
    const encoder = new TextEncoder();
    const write = (sequence: string): void => {
      if (session?.open === true) session.write(encoder.encode(sequence));
    };
    return Effect.gen(function* () {
      const resume = yield* ProgramResume.ProgramResume;
      let signalled = false;
      // Set before anything else reacts to the signal, so neither the clear nor the forget runs.
      yield* listen(config.exitSignals ?? defaultExitSignals, () => {
        signalled = true;
      });
      yield* listen(["SIGCONT"], () => Effect.runSync(resume.refresh));
      // Every end but a signal deletes this run's files: a quit, a failure, an interrupt.
      const forget = Effect.suspend(() => (signalled ? Effect.void : resume.forget));
      yield* OpenTuiHost.run(component, props, {
        ...mountOptions,
        renderer: {
          ...config,
          ...(session === undefined ? {} : { nativeSession: session }),
          // Runs inside `destroy()`, before the session closes, so the clear still goes out.
          onDestroy: () => {
            config.onDestroy?.();
            if (!signalled) Effect.runSync(resume.clear);
          },
        },
      }).pipe(Effect.ensuring(forget));
    }).pipe(
      Effect.scoped,
      Effect.provide(
        ProgramResume.layer({ token, write, self }).pipe(Layer.provide(UserDirectories.layer)),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          // The renderer disposes a session it took. This covers one it never took.
          if (session !== undefined && !session.disposed) session.dispose();
        }),
      ),
    );
  }) as any;
