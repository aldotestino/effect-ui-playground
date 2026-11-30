# @app/ui-opentui-resume

Program resume for `@effect/ui-opentui` apps. A terminal that supports the [Program Resume Protocol (OSC 7577)](https://www.superlogical.com/rex/docs/build/program-resume) (it sets `OSC7577_TOKEN`) can run the app again after the terminal restarts, and the app picks up where it left off.

```ts
import { OpenTuiResume } from "@app/ui-opentui-resume";

// Describe what to bring back with a Schema, here the Counter's own props.
export const CounterResume = OpenTuiResume.make("effect-ui-counter", CounterProps);

// Report it from the Model, for as long as the component returns the Subscription.
subscriptions: ({ model }) => [CounterResume.report({ initialCount: model.count })];

// Run with OpenTuiResume.run instead of OpenTuiHost.run, restoring at startup:
// the reported props in a resumed run, the fallback otherwise.
OpenTuiResume.run(Counter, CounterResume.restore({})).pipe(
  Effect.provide(NodeServices.layer), // FileSystem and Path, for the state files
  NodeRuntime.runMain,
);
```

The app never builds or parses a command line. Each value is encoded with the Schema and saved to a state file of this run, and the terminal is given one fixed command: the program's own (the runtime, its flags and the entry script, or `self`) followed by `--resume <uuid>`. A run started that way decodes the file with the same Schema. Without the flag, or with a file that's gone or doesn't decode, `restore` returns the fallback.

Shaped like an `@effect/ui-opentui` module, so it can move there as written:

```text
src/
├── OpenTuiResume.ts              # make → report / restore, run, the ProgramResume service and its layer
├── testing/TestOpenTuiResume.ts  # a ProgramResume for TestHost, Story and Scene tests
└── internal/                     # the protocol, what is read from the process, and how a run's end is handled; not exported
```

## How an app ends

| End                                                                            | Record  | This run's state file |
| ------------------------------------------------------------------------------ | ------- | --------------------- |
| The terminal went away: SIGHUP, SIGTERM, SIGPIPE                               | kept    | kept                  |
| The program ended: Ctrl+C, `OpenTuiCommand.quit()`, SIGINT, SIGQUIT, a failure | cleared | deleted               |

SIGHUP and SIGTERM are what a closing terminal, a logout and a shutdown send, and the spec forbids a clear on them. While the app runs, dropping the last `report` of a name deletes that name's state file, and dropping every `report` also clears the record. Both wait for a 100 ms grace first, so that a changed value reports once instead of clearing and reporting.

With a custom `renderer.exitSignals`, SIGHUP and SIGPIPE count as the terminal going away only when they are in the list. A signal the app doesn't exit on is left alone, so the app keeps running and a later quit still clears. SIGTERM always counts, because `NodeRuntime.runMain` ends the app on it.

## Testing

`TestOpenTuiResume.layer` replaces `ProgramResume` in `TestHost` tests: it writes nothing, records what components report, and gives `restore` the values a test starts it with.

```ts
const root = yield * TestHost.mount(Counter, CounterResume.restore({}));
yield * TestHost.settle;
yield * TestOpenTuiResume.reported(CounterResume); // => Option.some({ initialCount: 3 })
// with Layer.mergeAll(TestHost.layer(), TestOpenTuiEvents.layer,
//   TestOpenTuiResume.layer(TestOpenTuiResume.resumed(CounterResume, { initialCount: 3 })))
```

## Details

- **State files**: one per run, under `UserDirectories.state(name)/resume/`, readable only by the user, written aside and renamed so a crash never leaves half a file. Loading one counts as use. Files not saved or loaded for 30 days are removed.
- **Output**: reports go through the renderer's own output queue, between frames.
- **Stop and continue**: on SIGCONT the app reports again, since another program may have replaced the record meanwhile.
- **Token**: read once and removed from `process.env`, so child processes can't report in the app's place. It's never written to the terminal, only the mac is.
- **A compiled executable** passes its name as `self`: `OpenTuiResume.run(Counter, props, { self: ["counter"] })`.

A terminal decides what it trusts. Rex resumes only commands a rule in `init.lua` names, and the command is always the same, so one rule covers any state:

```lua
rex.set("resume.trust.counter", { command = { "counter", "--resume", rex.match.uuid } })
```
