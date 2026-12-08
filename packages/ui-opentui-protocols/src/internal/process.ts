/**
 * What resume reads from the process it runs in: the terminal's token, the
 * program's own command, the run it was started to resume, and which signals
 * mean the terminal went away.
 *
 * @internal
 */
import { Option } from "effect";
import * as Osc7577 from "./osc7577.ts";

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
 * the command runs from any directory.
 */
export const selfCommand = (): ReadonlyArray<string> => {
  const script = process.argv[1];
  return script === undefined
    ? [process.execPath, ...process.execArgv]
    : [process.execPath, ...process.execArgv, script];
};

/**
 * The signals that mean the terminal went away, after which the program must
 * not clear its record: the restart is what the record is for. The spec names
 * SIGHUP and SIGTERM, which a closing terminal, a logout and a shutdown send.
 * SIGPIPE is the output gone. Any other end, such as SIGINT or SIGQUIT sent by
 * hand, or a crash, is the program ending, and clears it.
 */
export const terminalGoneSignals: ReadonlyArray<NodeJS.Signals> = ["SIGHUP", "SIGTERM", "SIGPIPE"];

/**
 * The terminal-gone signals that end a run whose renderer exits on
 * `exitSignals` (OpenTUI's own list when `undefined`). SIGTERM always does,
 * through `NodeRuntime.runMain`. Any other one the renderer doesn't exit on
 * leaves the program running, so it mustn't count as the terminal gone:
 * listening on it would also take away Node's default exit on it.
 */
export const terminalGoneSignalsFor = (
  exitSignals: ReadonlyArray<NodeJS.Signals> | undefined,
): ReadonlyArray<NodeJS.Signals> =>
  exitSignals === undefined
    ? terminalGoneSignals
    : terminalGoneSignals.filter((signal) => signal === "SIGTERM" || exitSignals.includes(signal));
