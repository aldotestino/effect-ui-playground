# @app/program-resume

The [Program Resume Protocol (OSC 7577)](https://www.superlogical.com/rex/docs/build/program-resume) for Effect UI terminal apps. A terminal that supports it (it sets `OSC7577_TOKEN`) can run your app again after the terminal restarts, and the app picks up where it left off.

```ts
// Describe what to bring back with a Schema, here the Counter's own props.
export const CounterResume = ProgramResume.make("effect-ui-counter", CounterProps);

// Report it from the Model, for as long as the component returns the Subscription.
subscriptions: ({ model }) => [CounterResume.report({ initialCount: model.count })];

// Restore it at startup: the reported props in a resumed run, the fallback otherwise.
ProgramResumeOpenTui.run(Counter, CounterResume.restore({})).pipe(
  Effect.provide(NodeServices.layer), // FileSystem and Path, for the state files
  NodeRuntime.runMain,
);
```

The app never builds or parses a command line. Each value is encoded with the Schema and saved to a state file of this run, and the terminal is given one fixed command: the program's own (the runtime, its flags and the entry script, or `self`) followed by `--resume <uuid>`. A run started that way decodes the file with the same Schema. Without the flag, or with a file that's gone or doesn't decode, `restore` returns the fallback.

| Module                 | Has                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `ProgramResume`        | `make` (a Schema's `report` and `restore`), the `ProgramResume` service and `layer`, and `report(args)` for a command written by hand |
| `ProgramResumeOpenTui` | `run`, a drop-in for `OpenTuiHost.run` that writes reports through the renderer's output queue, between frames                        |
| `Osc7577`              | The protocol itself: pure, synchronous builders for reports and clears, with the spec's checks                                        |

What it does for you:

- **Changes**: each new value is saved and reported. Dropping the Subscription clears the record after a 100 ms grace, so a change doesn't produce a clear followed by a report.
- **Quitting**: a user's quit (Ctrl+C, `OpenTuiCommand.quit()`) or a failure clears the record and deletes this run's state file. SIGHUP, SIGTERM and the other signals OpenTUI exits on leave both in place, because that is the restart they exist for.
- **State files**: one per run, under `UserDirectories.state(name)/resume/`, readable only by the user, written aside and renamed so a crash never leaves half a file. Loading one counts as use. Files not saved or loaded for 30 days are removed.
- **Stop and continue**: on SIGCONT it reports again, since another program may have replaced the record meanwhile.
- **Token**: read once and removed from `process.env`, so child processes can't report in the app's place. It's never written to the terminal, only the mac is.

For a compiled executable, pass its name as `self`, so the terminal runs it from PATH:

```ts
ProgramResumeOpenTui.run(Counter, CounterResume.restore({}), { self: ["counter"] });
```

A terminal may also decide what it trusts. Rex, for one, resumes only commands a rule in `init.lua` names, and the command is always the same, so one rule covers any state:

```lua
rex.set("resume.trust.counter", { command = { "counter", "--resume", rex.match.uuid } })
```

Declare it in one component, usually the root. The terminal keeps one record per process, so the last report wins.
