/**
 * The Program Resume Protocol (OSC 7577), program side: builds the reports a
 * program sends so that its terminal can bring it back after a restart.
 *
 * https://www.superlogical.com/rex/docs/build/program-resume
 *
 * Everything here is pure and synchronous. A report is checked before it is
 * built, so a command a terminal would reject is never sent: `report` fails
 * with `InvalidCommand` instead, and the caller sends `clear` so that an
 * older command isn't resumed in its place.
 *
 * @internal
 */
// Synchronous on purpose: the clear a user's quit sends is written inside OpenTUI's
// `destroy()`, before its output closes, and Effect's Digest runs on async WebCrypto.
// oxlint-disable-next-line effecttsgo/node-builtin-import
import { createHash } from "node:crypto";
import { Data, Result } from "effect";
import { Base64 } from "effect/encoding";

/** The variable a terminal that supports the protocol sets. */
export const tokenVariable = "OSC7577_TOKEN";

/** The longest sequence every terminal accepts, in bytes, opener and terminator included. */
export const maxReportBytes = 2048;

/** The most `argv` elements every terminal accepts. */
export const maxArgv = 64;

/** A command the terminal runs to resume the program, and where to run it. */
export interface ResumeCommand {
  /** The program, a bare name looked up on PATH or an absolute path, then its arguments. */
  readonly argv: ReadonlyArray<string>;
  /** An absolute directory to resume in. */
  readonly cwd?: string | undefined;
}

/** Who reports, and when: the owning process and the time in seconds since the epoch. */
export interface Stamp {
  readonly pid: number;
  readonly time: number;
}

/** A command that can't be reported, and why. */
export class InvalidCommand extends Data.TaggedError("InvalidCommand")<{
  readonly reason: string;
}> {}

/** Whether `value` is a token as the spec defines one: 22 to 64 of `[A-Za-z0-9_-]`. */
export const isToken = (value: string): boolean => /^[A-Za-z0-9_-]{22,64}$/.test(value);

// C0, DEL and C1 controls.
// oxlint-disable-next-line eslint/no-control-regex
const control = /[\u0000-\u001f\u007f-\u009f]/;
// A string with a lone surrogate has no UTF-8 encoding.
const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const textProblem = (label: string, text: string): string | undefined =>
  control.test(text)
    ? `${label} contains a control character`
    : loneSurrogate.test(text)
      ? `${label} is not valid UTF-8`
      : undefined;

/** Why `command` can't be reported, or `undefined` when it can. */
export const problem = (command: ResumeCommand): string | undefined => {
  const [program] = command.argv;
  if (program === undefined || program === "") return "argv has no program";
  if (command.argv.length > maxArgv) return `argv has more than ${maxArgv} elements`;
  if (!program.startsWith("/") && (program.includes("/") || program.startsWith("-"))) {
    return "the program must be a bare command name or an absolute path";
  }
  for (const [index, arg] of command.argv.entries()) {
    const found = textProblem(`argv[${index}]`, arg);
    if (found !== undefined) return found;
  }
  if (command.cwd !== undefined) {
    if (!command.cwd.startsWith("/")) return "cwd must be an absolute path";
    const found = textProblem("cwd", command.cwd);
    if (found !== undefined) return found;
  }
  return undefined;
};

const stamp = ({ pid, time }: Stamp): string => {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new RangeError(`Invalid pid: ${pid}`);
  if (!Number.isSafeInteger(time) || time < 1) throw new RangeError(`Invalid time: ${time}`);
  return `pid=${pid}:time=${time}`;
};

/** The mac of a body: SHA-256 of the body, a colon and the token, in lowercase hex. */
export const mac = (body: string, token: string): string =>
  createHash("sha256").update(`${body}:${token}`, "utf8").digest("hex");

const seal = (body: string, token: string): string =>
  `\x1b]7577;${body}:mac=${mac(body, token)}\x1b\\`;

/** The sequence that reports `command`, or why it can't be reported. */
export const report = (
  at: Stamp,
  command: ResumeCommand,
  token: string,
): Result.Result<string, InvalidCommand> => {
  const reason = problem(command);
  if (reason !== undefined) return Result.fail(new InvalidCommand({ reason }));
  const argv = command.argv.map((arg) => Base64.encode(arg)).join(",");
  const cwd = command.cwd === undefined ? "" : `:cwd=${Base64.encode(command.cwd)}`;
  const sequence = seal(`${stamp(at)}:argv=${argv}${cwd}`, token);
  // Every byte of a sealed report is ASCII, so its length is its size.
  return sequence.length > maxReportBytes
    ? Result.fail(
        new InvalidCommand({ reason: `the report is longer than ${maxReportBytes} bytes` }),
      )
    : Result.succeed(sequence);
};

/** The sequence that removes the record of `at.pid`. */
export const clear = (at: Stamp, token: string): string => seal(`${stamp(at)}:clear=1`, token);
