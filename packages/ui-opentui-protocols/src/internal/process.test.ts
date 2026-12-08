import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import * as Osc7577 from "./osc7577.ts";
import * as Process from "./process.ts";

describe("process", () => {
  it("reads only a UUID after --resume", () => {
    const id = "015d3962-6f9e-45c3-92bc-c7cef5068215";
    assert.deepStrictEqual(Process.launchId(["--resume", id]), Option.some(id));
    assert.deepStrictEqual(Process.launchId([`--resume=${id}`]), Option.some(id));
    assert.deepStrictEqual(Process.launchId(["--resume", "../../.ssh/id"]), Option.none());
    assert.deepStrictEqual(Process.launchId(["--resume"]), Option.none());
    assert.deepStrictEqual(Process.launchId([]), Option.none());
  });

  it("counts only the terminal-gone signals the run exits on", () => {
    assert.deepStrictEqual(Process.terminalGoneSignalsFor(undefined), Process.terminalGoneSignals);
    assert.deepStrictEqual(Process.terminalGoneSignalsFor([]), ["SIGTERM"]);
    assert.deepStrictEqual(Process.terminalGoneSignalsFor(["SIGINT", "SIGPIPE"]), [
      "SIGTERM",
      "SIGPIPE",
    ]);
  });

  it("takes a valid token out of the environment", () => {
    const token = "dummy-token-replace-me";
    const env: NodeJS.ProcessEnv = { [Osc7577.tokenVariable]: token, HOME: "/home/user" };
    assert.strictEqual(Process.takeToken(env), token);
    assert.deepStrictEqual(env, { HOME: "/home/user" });

    const invalid: NodeJS.ProcessEnv = { [Osc7577.tokenVariable]: "short" };
    assert.isUndefined(Process.takeToken(invalid));
    assert.deepStrictEqual(invalid, {});
  });
});
