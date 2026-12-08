import type { ProgramStatus } from "@opentui/core";
import { assert, describe, it } from "@effect/vitest";
import { Result } from "effect";
import * as StatusRecords from "./statusRecords.ts";

const recordsOf = (...reports: ReadonlyArray<StatusRecords.Report>) =>
  new Map(
    reports.map((report) => {
      const record = Result.getOrThrow(StatusRecords.normalize(report));
      return [record.id, record] as const;
    }),
  );

const reportOf = (report: StatusRecords.Report): ProgramStatus =>
  Result.getOrThrow(StatusRecords.normalize(report)).report;

describe("statusRecords", () => {
  it("rounds and clamps progress, and drops what doesn't go with the state", () => {
    assert.deepStrictEqual(reportOf({ state: "working", progress: 140.4 }), {
      state: "working",
      progress: 100,
    });
    assert.deepStrictEqual(reportOf({ state: "working", progress: Number.NaN }), {
      state: "working",
    });
    // `kind` and `progress` aren't part of a `done` report, even when an untyped caller passes them.
    assert.deepStrictEqual(
      reportOf({ state: "done", kind: "auth", progress: 3 } as StatusRecords.Report),
      { state: "done" },
    );
  });

  it("gives equal reports equal keys, whatever order their fields were written in", () => {
    const a = StatusRecords.normalize({ state: "idle", message: "m", app: "x" });
    const b = StatusRecords.normalize({ app: "x", message: "m", state: "idle" });
    assert.strictEqual(Result.getOrThrow(a).key, Result.getOrThrow(b).key);
  });

  it("puts text on one line, as valid UTF-8, within the limits", () => {
    assert.strictEqual(StatusRecords.fit("two\nlines\ttabbed\u009b", 100), "two lines tabbed ");
    assert.strictEqual(StatusRecords.fit("lone \uD800 surrogate", 100), "lone � surrogate");
    // Cut between code points: "é" is two bytes and the ellipsis three.
    assert.strictEqual(StatusRecords.fit("ééééé", 8), "éé…");
    const long = StatusRecords.fit("x".repeat(5000), StatusRecords.maxMessageBytes);
    assert.strictEqual(new TextEncoder().encode(long).length, StatusRecords.maxMessageBytes);
  });

  it("refuses an id or an app outside the grammar", () => {
    const failed = [
      { state: "idle", id: "" },
      { state: "idle", id: "a//b" },
      { state: "idle", id: "has space" },
      { state: "idle", id: "a/b/c/d/e/f/g/h/i" },
      { state: "idle", id: "x".repeat(33) },
      { state: "idle", app: "my app" },
    ].map((report) => Result.isFailure(StatusRecords.normalize(report as StatusRecords.Report)));
    assert.deepStrictEqual(failed, [true, true, true, true, true, true]);
    assert.isTrue(
      Result.isSuccess(StatusRecords.normalize({ state: "idle", id: "build/test-1.2_x+y" })),
    );
  });

  describe("plan", () => {
    it("reports what's new or changed, and nothing for what's the same", () => {
      const current = recordsOf({ state: "working", message: "a" }, { state: "idle", id: "x" });
      const target = recordsOf({ state: "done", message: "b" }, { state: "idle", id: "x" });
      assert.deepStrictEqual(StatusRecords.plan(current, target), [
        { state: "done", message: "b" },
      ]);
    });

    it("clears a record, then reports again the ones beneath it that stay", () => {
      const current = recordsOf(
        { state: "working", id: "build" },
        { state: "working", id: "build/test" },
        { state: "working", id: "build/lint" },
        { state: "idle", id: "deploy" },
      );
      const target = recordsOf(
        { state: "working", id: "build/test" },
        { state: "idle", id: "deploy" },
      );
      assert.deepStrictEqual(StatusRecords.plan(current, target), [
        { state: "clear", id: "build" },
        { state: "working", id: "build/test" },
      ]);
    });

    it("clears the root with no id, which removes every record", () => {
      const current = recordsOf({ state: "idle" }, { state: "done", id: "job" });
      const target = recordsOf({ state: "done", id: "job" });
      assert.deepStrictEqual(StatusRecords.plan(current, target), [
        { state: "clear" },
        { state: "done", id: "job" },
      ]);
    });
  });
});
