import type { ProgramStatus } from "@opentui/core";
import { assert, describe, it } from "@effect/vitest";
import { Result } from "effect";
import * as Osc7501 from "./osc7501.ts";

const recordsOf = (...reports: ReadonlyArray<Osc7501.Report>) =>
  new Map(
    reports.map((report) => {
      const record = Result.getOrThrow(Osc7501.normalize(report));
      return [record.id, record] as const;
    }),
  );

const reportOf = (report: Osc7501.Report): ProgramStatus =>
  Result.getOrThrow(Osc7501.normalize(report)).report;

describe("osc7501", () => {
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
      reportOf({ state: "done", kind: "auth", progress: 3 } as Osc7501.Report),
      { state: "done" },
    );
  });

  it("gives equal reports equal keys, whatever order their fields were written in", () => {
    const a = Osc7501.normalize({ state: "idle", message: "m", app: "x" });
    const b = Osc7501.normalize({ app: "x", message: "m", state: "idle" });
    assert.strictEqual(Result.getOrThrow(a).key, Result.getOrThrow(b).key);
  });

  it("puts text on one line, as valid UTF-8, within the limits", () => {
    assert.strictEqual(Osc7501.fit("two\nlines\ttabbed\u009b", 100), "two lines tabbed ");
    assert.strictEqual(Osc7501.fit("lone \uD800 surrogate", 100), "lone � surrogate");
    // Cut between code points: "é" is two bytes and the ellipsis three.
    assert.strictEqual(Osc7501.fit("ééééé", 8), "éé…");
    const long = Osc7501.fit("x".repeat(5000), Osc7501.maxMessageBytes);
    assert.strictEqual(new TextEncoder().encode(long).length, Osc7501.maxMessageBytes);
  });

  it("refuses an id or an app outside the grammar", () => {
    const failed = [
      { state: "idle", id: "" },
      { state: "idle", id: "a//b" },
      { state: "idle", id: "has space" },
      { state: "idle", id: "a/b/c/d/e/f/g/h/i" },
      { state: "idle", id: "x".repeat(33) },
      { state: "idle", app: "my app" },
    ].map((report) => Result.isFailure(Osc7501.normalize(report as Osc7501.Report)));
    assert.deepStrictEqual(failed, [true, true, true, true, true, true]);
    assert.isTrue(Result.isSuccess(Osc7501.normalize({ state: "idle", id: "build/test-1.2_x+y" })));
  });

  describe("plan", () => {
    it("reports what's new or changed, and nothing for what's the same", () => {
      const current = recordsOf({ state: "working", message: "a" }, { state: "idle", id: "x" });
      const target = recordsOf({ state: "done", message: "b" }, { state: "idle", id: "x" });
      assert.deepStrictEqual(Osc7501.plan(current, target), [{ state: "done", message: "b" }]);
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
      assert.deepStrictEqual(Osc7501.plan(current, target), [
        { state: "clear", id: "build" },
        { state: "working", id: "build/test" },
      ]);
    });

    it("clears the root with no id, which removes every record", () => {
      const current = recordsOf({ state: "idle" }, { state: "done", id: "job" });
      const target = recordsOf({ state: "done", id: "job" });
      assert.deepStrictEqual(Osc7501.plan(current, target), [
        { state: "clear" },
        { state: "done", id: "job" },
      ]);
    });
  });
});
