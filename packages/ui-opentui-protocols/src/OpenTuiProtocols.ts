/**
 * Runs an `@effect/ui-opentui` app with the terminal protocols of this
 * package provided: `OpenTuiResume`'s `ProgramResume` and `OpenTuiStatus`'s
 * `ProgramStatus`.
 *
 *   OpenTuiProtocols.run(Counter, CounterResume.restore({})).pipe(
 *     Effect.provide(NodeServices.layer), // FileSystem and Path, for resume's state files
 *     NodeRuntime.runMain,
 *   )
 *
 * Both write through the renderer's own output queue, between frames, and
 * end the same way:
 *
 * - The terminal goes away (SIGHUP, SIGTERM, SIGPIPE): nothing more is
 *   written, and resume's files stay. That is the restart they exist for.
 * - Anything else (Ctrl+C, `OpenTuiCommand.quit()`, SIGINT, a failure): the
 *   resume record is cleared and this run's files deleted, and every status
 *   record is cleared but the `done` and `error` ones.
 * - A stop and continue (SIGCONT): both report again, since another program
 *   may have replaced their records meanwhile.
 *
 * @stability experimental
 */
import type * as Component from "effect/ui/Component";
import type * as View from "effect/ui/View";
import type { OpenTui } from "@effect/ui-opentui";
import { OpenTuiHost } from "@effect/ui-opentui";
import { NativeSession, type ProgramStatus } from "@opentui/core";
import { Effect, type FileSystem, Layer, type Path } from "effect";
import { UserDirectories } from "effect/persistence";
import * as Process from "./internal/process.ts";
import * as Shutdown from "./internal/shutdown.ts";
import * as OpenTuiResume from "./OpenTuiResume.ts";
import * as OpenTuiStatus from "./OpenTuiStatus.ts";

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
  /** The program's own command, for resume, such as `["counter"]` for an executable on PATH. */
  readonly self?: ReadonlyArray<string> | undefined;
}

/**
 * Runs an OpenTUI application as `OpenTuiHost.run` does, with
 * `ProgramResume` and `ProgramStatus` provided. It needs a `FileSystem` and
 * a `Path`, such as `NodeServices.layer`, for resume's state files.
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
  props: Component.PropsInput<Props, never, RP>,
  options?: RunOptions<V, RF, Events>,
): Effect.Effect<
  void,
  never,
  | Exclude<R | RF | RP, OpenTui.Host | OpenTuiResume.ProgramResume | OpenTuiStatus.ProgramStatus>
  | FileSystem.FileSystem
  | Path.Path
> =>
  Effect.suspend((): Effect.Effect<void, never, any> => {
    const { self, ...mountOptions } = options ?? {};
    const config = mountOptions.renderer ?? {};
    // A session OpenTUI can't take is left to OpenTUI, and nothing is written.
    const session =
      config.bufferedOutput === "memory"
        ? undefined
        : new NativeSession(config.stdout ?? process.stdout);
    const token = session === undefined ? undefined : Process.takeToken();
    const encoder = new TextEncoder();
    // The renderer takes the session over, and the protocols share its output queue.
    const write = (sequence: string): void => {
      if (session?.open === true) session.write(encoder.encode(sequence));
    };
    // False when OpenTUI dropped the report (output backpressure, a closing session),
    // so status sends it again. With no session there's nothing to send it to.
    const setProgramStatus = (report: ProgramStatus): boolean =>
      session === undefined || (session.open && session.setProgramStatus(report));
    return Effect.gen(function* () {
      const resume = yield* OpenTuiResume.ProgramResume;
      const status = yield* OpenTuiStatus.ProgramStatus;
      const lifecycle = Shutdown.all(Shutdown.status(status), Shutdown.resume(resume));
      yield* Shutdown.run(lifecycle, config.exitSignals, (end) =>
        OpenTuiHost.run(component, props, {
          ...mountOptions,
          renderer: {
            ...config,
            ...(session === undefined ? {} : { nativeSession: session }),
            // Runs inside `destroy()`, before the session closes, so the clears still go out.
            onDestroy: () => {
              config.onDestroy?.();
              end();
            },
          },
        }),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          OpenTuiResume.layer({ token, write, self }).pipe(Layer.provide(UserDirectories.layer)),
          OpenTuiStatus.layer({ write: setProgramStatus }),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          // The renderer disposes a session it took. This covers one it never took.
          if (session !== undefined && !session.disposed) session.dispose();
        }),
      ),
    );
  }) as any;
