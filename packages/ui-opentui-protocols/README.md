# @app/ui-opentui-protocols

Terminal protocols for `@effect/ui-opentui` apps, run together by `OpenTuiProtocols.run`:

- **Resume** ([OSC 7577](https://www.superlogical.com/rex/docs/build/program-resume)): a terminal that supports it (it sets `OSC7577_TOKEN`) can run the app again after the terminal restarts, and the app picks up where it left off.
- **Status** ([OSC 7501](https://www.superlogical.com/rex/docs/build/program-status)): the app tells the terminal what it's doing (idle, working, waiting on the user, finished or failed) and why, so the terminal can show it while the user is elsewhere.

```ts
import { OpenTuiProtocols, OpenTuiResume, OpenTuiStatus } from "@app/ui-opentui-protocols";

// Describe what to bring back with a Schema, here the Counter's own props.
export const CounterResume = OpenTuiResume.make("effect-ui-counter", CounterProps);
// Name the program its status reports come from.
export const CounterStatus = OpenTuiStatus.make("effect-ui-counter");

// Report both from the Model, for as long as the component returns the Subscriptions.
subscriptions: ({ model }) => [
  CounterResume.report({ initialCount: model.count }),
  model.busy
    ? CounterStatus.report({ state: "working", progress: model.percent, message: "Counting up" })
    : CounterStatus.report({ state: "idle" }),
];

// Run with OpenTuiProtocols.run instead of OpenTuiHost.run, restoring at startup:
// the reported props in a resumed run, the fallback otherwise.
OpenTuiProtocols.run(Counter, CounterResume.restore({})).pipe(
  Effect.provide(NodeServices.layer), // FileSystem and Path, for resume's state files
  NodeRuntime.runMain,
);
```

Both write through the renderer's own output queue, between frames, so neither lands in the middle of one: resume with `NativeSession.write`, status with `NativeSession.setProgramStatus`. The one session is shared by both, which is why they're one package with one `run`.

Shaped like `@effect/ui-opentui` modules, so they can move there as written:

```text
src/
├── OpenTuiProtocols.ts           # run: OpenTuiHost.run with ProgramResume and ProgramStatus provided
├── OpenTuiResume.ts              # make → report / restore, the ProgramResume service and its layer
├── OpenTuiStatus.ts              # report, make → report, the ProgramStatus service and its layer
├── testing/                      # TestOpenTuiResume and TestOpenTuiStatus, for TestHost, Story and Scene tests
└── internal/                     # the protocols (osc7577, osc7501), what is read from the process, and how a run's end is handled; not exported
```

## Resume

The app never builds or parses a command line. Each value is encoded with the Schema and saved to a state file of this run, and the terminal is given one fixed command: the program's own (the runtime, its flags and the entry script, or `self`) followed by `--resume <uuid>`. A run started that way decodes the file with the same Schema. Without the flag, or with a file that's gone or doesn't decode, `restore` returns the fallback.

## Status

A terminal keeps one record per `id`; a report without one is the root record. Each `report` is a Subscription: a new value reports again, and when the last `report` of an id goes away and nothing replaces it within 100 ms, the record is cleared. Of two reports of one id, the newer is shown. Ids are paths (`build/test` is beneath `build`), so each component can report a record of its own, and a child takes its `app` from the nearest ancestor that has one.

| `state`   | Means                                             | With               |
| --------- | ------------------------------------------------- | ------------------ |
| `idle`    | At rest, waiting for the user's next instruction  |                    |
| `working` | Running                                           | `progress`         |
| `blocked` | Can't go on until the user acts                   | `kind`, `progress` |
| `done`    | Finished, and the user hasn't seen the result yet |                    |
| `error`   | Failed and stopped                                |                    |

A report is OpenTUI's `ProgramStatus`, but for `clear`. `kind` is `permission`, `question` or `auth`. `progress` is rounded and clamped to `0`–`100`; leave it out when there's no percentage. `message` and `title` are one line each: control characters become spaces, and text past the protocol's limits is cut with an ellipsis, since OpenTUI throws on such a report and a terminal would discard it. An `id` or `app` outside the protocol's grammar can't be fixed that way: `make` throws on a bad `app`, and a `report` with a bad `id` reports nothing and logs why.

OpenTUI does the protocol itself: `NativeSession.setProgramStatus` encodes each report and queues it with the frames, and the renderer asks the terminal whether it supports OSC 7501 (`renderer.capabilities.program_status`). This module decides which reports to send and when. It doesn't wait for that answer, since a terminal that doesn't support the protocol ignores it.

## How an app ends

| End                                                                            | Resume record | This run's state file | Status records                  |
| ------------------------------------------------------------------------------ | ------------- | --------------------- | ------------------------------- |
| The terminal went away: SIGHUP, SIGTERM, SIGPIPE                               | kept          | kept                  | left alone                      |
| The program ended: Ctrl+C, `OpenTuiCommand.quit()`, SIGINT, SIGQUIT, a failure | cleared       | deleted               | cleared, but `done` and `error` |

SIGHUP and SIGTERM are what a closing terminal, a logout and a shutdown send, and the resume spec forbids a clear on them. `done` and `error` status records outlive the program on purpose: they're what the user comes back to find, and the terminal decides when to stop showing them. A terminal drops `working` and `blocked` ones itself when the process exits.

While the app runs, dropping the last `report` of a name deletes that name's state file, and dropping every `report` also clears the record. Both wait for a 100 ms grace first, so that a changed value reports once instead of clearing and reporting.

With a custom `renderer.exitSignals`, SIGHUP and SIGPIPE count as the terminal going away only when they are in the list. A signal the app doesn't exit on is left alone, so the app keeps running and a later quit still clears. SIGTERM always counts, because `NodeRuntime.runMain` ends the app on it.

## Testing

`TestOpenTuiResume.layer` replaces `ProgramResume` in `TestHost` tests: it writes nothing, records what components report, and gives `restore` the values a test starts it with.

```ts
Effect.gen(function* () {
  yield* TestHost.mount(Counter, CounterResume.restore({}));
  yield* TestHost.settle;
  yield* TestOpenTuiResume.reported(CounterResume); // => Option.some({ initialCount: 3 })
}).pipe(
  Effect.scoped,
  Effect.provide(
    Layer.mergeAll(
      TestHost.layer(),
      TestOpenTuiEvents.layer,
      TestOpenTuiResume.layer(TestOpenTuiResume.resumed(CounterResume, { initialCount: 3 })),
    ),
  ),
);
```

`TestOpenTuiStatus.layer` replaces `ProgramStatus` the same way, and gives back the report a component makes now, by id:

```ts
Effect.gen(function* () {
  yield* TestOpenTuiStatus.reported(); // the root record
  // => Option.some({ state: "working", progress: 10, app: "effect-ui-counter", message: "Counting up to 10" })
  yield* TestOpenTuiStatus.reported("build/test"); // a child record
});
// with TestOpenTuiStatus.layer in the test's Layer
```

## Details

- **State files**: one per run, under `UserDirectories.state(name)/resume/`, readable only by the user, written aside and renamed so a crash never leaves half a file. Loading one counts as use. Files not saved or loaded for 30 days are removed.
- **Output**: reports go through the renderer's own output queue, between frames.
- **Stop and continue**: on SIGCONT the app reports both again, since another program may have replaced the records meanwhile.
- **Resume token**: read once and removed from `process.env`, so child processes can't report in the app's place. It's never written to the terminal, only the mac is.
- **A compiled executable** passes its name as `self`: `OpenTuiProtocols.run(Counter, props, { self: ["counter"] })`.

A terminal decides what it trusts. Rex resumes only commands a rule in `init.lua` names, and the command is always the same, so one rule covers any state:

```lua
rex.set("resume.trust.counter", { command = { "counter", "--resume", rex.match.uuid } })
```
