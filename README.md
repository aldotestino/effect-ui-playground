# effect-ui-playground

Experiments with [`@effect/ui`](https://github.com/Effect-TS/ui) and its tools: one component's logic, three hosts.

```
packages/domain   Counter's Schemas, init and update: no host, no DOM
packages/ui-opentui-resume  Program resume (OSC 7577) for the OpenTUI app (see its README)
apps/web          Html view (Vite, Tailwind, @effect/ui-kit), DevTools overlay, workbench
apps/tui          OpenTUI view for the terminal
apps/native       React Native view (Expo, Fabric, no React)
```

Each app finishes the shared definition with its own view:

```ts
Html.component(CounterSpec).make({ init, update, view }); // apps/web
OpenTui.component(CounterSpec).make({ init, update, view }); // apps/tui
Native.component(CounterSpec).make({ init, update, view }); // apps/native
```

## Commands

| Command                           | Does                                                                       |
| --------------------------------- | -------------------------------------------------------------------------- |
| `pnpm web`                        | Web app, plus the DevTools server and its MCP endpoint on `127.0.0.1:4774` |
| `pnpm devtools`                   | Only the DevTools server, for the terminal and native apps                 |
| `pnpm update:ui`                  | Pins every `@effect/ui*` package to the latest effect-ui `main` commit     |
| `pnpm tui`                        | Terminal app (Node 26.4+ with `--experimental-ffi`; or `start:bun`)        |
| `pnpm ios`                        | Builds the iOS dev client, installs it on a simulator and starts Metro     |
| `pnpm test`                       | Story tests for the shared logic                                           |
| `pnpm typecheck` / `lint` / `fmt` | tsrs, oxlint with the Effect rules, oxfmt                                  |

Every app sends its message log to the same DevTools server, so an agent connected to `http://127.0.0.1:4774/mcp` sees the web, terminal and native sessions. Only browser sessions accept `dispatch`.

The workbench is at `/__workbench/` while `pnpm web` runs, with one page per case in `apps/web/src/*.cases.ts`.

The `@effect/ui*` packages are pkg.pr.new snapshots of one effect-ui commit, listed once in `pnpm-workspace.yaml`. They are pinned to a commit rather than `@main` because the `@main` tarball changes on every effect-ui merge, which breaks the lockfile on a clean install such as CI. `pnpm update:ui` re-pins all of them to the latest `main` commit; `pnpm update:ui <sha>` pins a given one.
