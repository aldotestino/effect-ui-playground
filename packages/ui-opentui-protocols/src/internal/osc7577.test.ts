import { assert, describe, it } from "@effect/vitest";
import { Result } from "effect";
import * as Osc7577 from "./osc7577.ts";

// The token and reports from the spec's examples, whose macs are real.
const token = "dummy-token-replace-me";
const at = { pid: 74877, time: 1795543200 };

const sealed = (body: string, mac: string) => `\x1b]7577;${body}:mac=${mac}\x1b\\`;

const reported = (at: Osc7577.Stamp, command: Osc7577.ResumeCommand): string =>
  Result.getOrThrow(Osc7577.report(at, command, token));

const reason = (command: Osc7577.ResumeCommand): string => {
  const built = Osc7577.report(at, command, token);
  assert.isTrue(Result.isFailure(built));
  return Result.isFailure(built) ? built.failure.reason : "";
};

describe("Osc7577", () => {
  it("reports a command as in the spec", () => {
    assert.strictEqual(
      reported(at, { argv: ["nvim", "-S", "/home/user/.local/state/nvim/sessions/8f2c1d.vim"] }),
      sealed(
        "pid=74877:time=1795543200:argv=bnZpbQ==,LVM=,L2hvbWUvdXNlci8ubG9jYWwvc3RhdGUvbnZpbS9zZXNzaW9ucy84ZjJjMWQudmlt",
        "9dbb99bfb856749a87563839d7ce9062818d78cf25909db93f309e0cd3b1909b",
      ),
    );
  });

  it("reports a working directory as in the spec", () => {
    assert.strictEqual(
      reported(at, { argv: ["lazygit"], cwd: "/home/user/src/project" }),
      sealed(
        "pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==",
        "35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1",
      ),
    );
  });

  it("reports the spec's wrapper", () => {
    assert.strictEqual(
      reported({ pid: 90412, time: 1795543200 }, { argv: ["resume-wrap", "ssh", "devbox"] }),
      sealed(
        "pid=90412:time=1795543200:argv=cmVzdW1lLXdyYXA=,c3No,ZGV2Ym94",
        "e76149d0ba54a83570ffab0583867dacdfa23928ba9d18604f0badea88b62b65",
      ),
    );
  });

  it("clears as in the spec", () => {
    assert.strictEqual(
      Osc7577.clear(at, token),
      sealed(
        "pid=74877:time=1795543200:clear=1",
        "c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93",
      ),
    );
  });

  it("encodes arguments as UTF-8 and keeps empty ones", () => {
    assert.include(
      reported(at, { argv: ["/usr/bin/printf", "", "é"] }),
      "argv=L3Vzci9iaW4vcHJpbnRm,,w6k=:",
    );
  });

  it("rejects commands a terminal would reject", () => {
    assert.strictEqual(reason({ argv: [] }), "argv has no program");
    assert.strictEqual(reason({ argv: [""] }), "argv has no program");
    assert.strictEqual(
      reason({ argv: ["./run.sh"] }),
      "the program must be a bare command name or an absolute path",
    );
    assert.strictEqual(
      reason({ argv: ["bin/app"] }),
      "the program must be a bare command name or an absolute path",
    );
    assert.strictEqual(
      reason({ argv: ["-x"] }),
      "the program must be a bare command name or an absolute path",
    );
    assert.strictEqual(reason({ argv: ["nvim", "a\nb"] }), "argv[1] contains a control character");
    assert.strictEqual(
      reason({ argv: ["nvim", "\u009b"] }),
      "argv[1] contains a control character",
    );
    assert.strictEqual(reason({ argv: ["nvim", "\ud800"] }), "argv[1] is not valid UTF-8");
    assert.strictEqual(reason({ argv: ["nvim"], cwd: "project" }), "cwd must be an absolute path");
    assert.strictEqual(
      reason({ argv: Array.from({ length: 65 }, () => "x") }),
      "argv has more than 64 elements",
    );
    assert.strictEqual(
      reason({ argv: ["nvim", "x".repeat(2000)] }),
      "the report is longer than 2048 bytes",
    );
  });

  it("accepts tokens of the spec's length and alphabet", () => {
    assert.isTrue(Osc7577.isToken("a".repeat(22)));
    assert.isTrue(Osc7577.isToken("A-z_09".repeat(10)));
    assert.isFalse(Osc7577.isToken("a".repeat(21)));
    assert.isFalse(Osc7577.isToken("a".repeat(65)));
    assert.isFalse(Osc7577.isToken(`${"a".repeat(22)}:`));
  });
});
