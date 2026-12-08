/**
 * The Program Status Protocol (OSC 7501), program side: makes the reports a
 * program sends to tell its terminal what it is doing, and keeps track of the
 * records they leave.
 *
 * https://www.superlogical.com/rex/docs/build/program-status
 *
 * OpenTUI encodes and writes each report (`NativeSession.setProgramStatus`)
 * and throws on one the protocol forbids. What's here is what it leaves to
 * the program: making a report valid, and planning the reports that take the
 * terminal from the records it holds to new ones, since each report replaces
 * its record and a clear removes everything beneath it.
 *
 * Everything here is pure and synchronous. A terminal discards a report whole
 * when its text breaks a rule, so text is made to fit instead: control
 * characters become spaces and long text is cut. Only an `id` or an `app`
 * outside the grammar fails, with `InvalidReport`, since there is no way to
 * fix one without changing what it names.
 *
 * @internal
 */
import type { ProgramStatus, ProgramStatusKind } from "@opentui/core";
import { Data, Result } from "effect";

interface Fields {
  /** The record, a `/` path such as `build/test`. Absent means the root record. */
  readonly id?: string | undefined;
  /** A stable identifier for the program, such as `cargo`. Children take it from the nearest ancestor. */
  readonly app?: string | undefined;
  /** A short label, for a program that reports several records. */
  readonly title?: string | undefined;
  /** One line: what the record is doing, waiting for, or finished. */
  readonly message?: string | undefined;
}

/**
 * One report: what one record is doing. Each replaces its record completely.
 * OpenTUI's `ProgramStatus` but for `clear`, readonly, and with `undefined`
 * allowed wherever a field is optional, so a Model's values fit as they are.
 */
export type Report =
  | (Fields & { readonly state: "idle" | "done" | "error" })
  | (Fields & {
      readonly state: "working";
      /** Percent done. Absent means busy with no percentage. */
      readonly progress?: number | undefined;
    })
  | (Fields & {
      readonly state: "blocked";
      readonly kind?: ProgramStatusKind | undefined;
      readonly progress?: number | undefined;
    });

/** What a program is doing. */
export type State = Report["state"];

/** A valid report, as OpenTUI sends it, the record it addresses (`""` for the root), and a key that tells reports apart. */
export interface Record {
  readonly id: string;
  readonly state: State;
  readonly key: string;
  readonly report: Exclude<ProgramStatus, { state: "clear" }>;
}

/** A report that can't be sent, and why. */
export class InvalidReport extends Data.TaggedError("InvalidReport")<{
  readonly reason: string;
}> {}

/** The most UTF-8 bytes of `message` and `title` every terminal accepts. */
export const maxMessageBytes = 2048;
export const maxTitleBytes = 192;

const name = /^[A-Za-z0-9_.+-]{1,32}$/;

/** Why `id` can't name a record, or `undefined` when it can. */
export const idProblem = (id: string): string | undefined => {
  if (id.length > 128) return "id is longer than 128 bytes";
  const segments = id.split("/");
  if (segments.length > 8) return "id is deeper than 8 levels";
  return segments.every((segment) => name.test(segment))
    ? undefined
    : "each id segment must be 1 to 32 of [A-Za-z0-9_.+-]";
};

/** Whether `app` is a valid program identifier. */
export const isApp = (app: string): boolean => name.test(app);

// C0, DEL and C1 controls, which a terminal refuses, and lone surrogates, which have no UTF-8.
// oxlint-disable-next-line eslint/no-control-regex
const control = /[\u0000-\u001f\u007f-\u009f]/g;
const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const encoder = new TextEncoder();

/** `text` on one line, as valid UTF-8, cut to `maxBytes` with an ellipsis. */
export const fit = (text: string, maxBytes: number): string => {
  const line = text.replace(control, " ").replace(loneSurrogate, "�");
  if (encoder.encode(line).length <= maxBytes) return line;
  // Cut between code points, leaving room for the three bytes of the ellipsis.
  let bytes = 0;
  let cut = "";
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > maxBytes - 3) break;
    bytes += size;
    cut += char;
  }
  return `${cut}…`;
};

/**
 * `report` made valid: text fitted, `progress` rounded and clamped to
 * `0`–`100` (or left out when it isn't a number), and `kind` and `progress`
 * dropped from a state they don't go with. Fails on an `id` or `app` outside
 * the grammar.
 */
export const normalize = (report: Report): Result.Result<Record, InvalidReport> => {
  // Built key by key, in a fixed order, so equal reports have equal keys.
  const out: { [key: string]: string | number } = { state: report.state };
  if (report.id !== undefined) {
    const reason = idProblem(report.id);
    if (reason !== undefined) return Result.fail(new InvalidReport({ reason }));
    out.id = report.id;
  }
  if (report.state === "blocked" && report.kind !== undefined) out.kind = report.kind;
  if (
    (report.state === "working" || report.state === "blocked") &&
    report.progress !== undefined &&
    Number.isFinite(report.progress)
  ) {
    out.progress = Math.min(100, Math.max(0, Math.round(report.progress)));
  }
  if (report.app !== undefined) {
    if (!isApp(report.app)) {
      return Result.fail(new InvalidReport({ reason: "app must be 1 to 32 of [A-Za-z0-9_.+-]" }));
    }
    out.app = report.app;
  }
  if (report.title !== undefined) out.title = fit(report.title, maxTitleBytes);
  if (report.message !== undefined) out.message = fit(report.message, maxMessageBytes);
  return Result.succeed({
    id: report.id ?? "",
    state: report.state,
    key: JSON.stringify(out),
    report: out as unknown as Record["report"],
  });
};

/** The report that removes the record `id` and every record beneath it. `""` removes them all. */
export const clear = (id: string): ProgramStatus =>
  id === "" ? { state: "clear" } : { state: "clear", id };

/** Whether `id` is `parent` or beneath it. Every id is beneath the root. */
export const isWithin = (id: string, parent: string): boolean =>
  parent === "" || id === parent || id.startsWith(`${parent}/`);

const depth = (id: string): number => (id === "" ? 0 : id.split("/").length);

/**
 * The reports that take a terminal holding `current` to holding `target`,
 * both by id. A clear removes everything beneath its record too, so records
 * of `target` beneath a cleared one are reported again.
 */
export const plan = (
  current: ReadonlyMap<string, Record>,
  target: ReadonlyMap<string, Record>,
): ReadonlyArray<ProgramStatus> => {
  const reports: Array<ProgramStatus> = [];
  const gone = new Set<string>();
  const removed = [...current.keys()]
    .filter((id) => !target.has(id))
    .toSorted((a, b) => depth(a) - depth(b));
  for (const id of removed) {
    if (gone.has(id)) continue;
    reports.push(clear(id));
    for (const other of current.keys()) if (isWithin(other, id)) gone.add(other);
  }
  for (const [id, record] of target) {
    if (gone.has(id) || current.get(id)?.key !== record.key) reports.push(record.report);
  }
  return reports;
};
