# effect-ui-playground

Experiments with [Effect UI](https://github.com/Effect-TS/effect) (`effect/ui`) and its tools: one component's logic, three hosts.

```
packages/domain                Counter's Schemas, init and update: no host, no DOM
packages/ui-opentui-protocols  Program resume (OSC 7577) and status (OSC 7501) for the OpenTUI app (see its README)
apps/web                       Html view (Vite, Tailwind, effect/ui/kit), DevTools overlay, workbench
apps/tui                       OpenTUI view for the terminal
apps/mobile                    React Native view (Expo, Fabric, no React)
apps/macos                     React Native view for macOS (react-native-macos, Fabric, no React)
```

Each app finishes the shared definition with its own view:

```ts
Html.component(CounterSpec).make({ init, update, view }); // apps/web
OpenTui.component(CounterSpec).make({ init, update, view }); // apps/tui
Native.component(CounterSpec).make({ init, update, view }); // apps/mobile, apps/macos
```

## Commands

| Command                           | Does                                                                       |
| --------------------------------- | -------------------------------------------------------------------------- |
| `pnpm web`                        | Web app, plus the DevTools server and its MCP endpoint on `127.0.0.1:4774` |
| `pnpm devtools`                   | Only the DevTools server, for the terminal and mobile apps                 |
| `pnpm tui`                        | Terminal app (Node 26.4+ with `--experimental-ffi`; or `start:bun`)        |
| `pnpm ios`                        | Builds the iOS dev client, installs it on a simulator and starts Metro     |
| `pnpm macos`                      | Installs the pods, starts the macOS app's Metro, then builds and opens it  |
| `pnpm test`                       | Story tests for the shared logic                                           |
| `pnpm typecheck` / `lint` / `fmt` | tsrs, oxlint with the Effect rules, oxfmt                                  |

Every app sends its message log to the same DevTools server, so an agent connected to `http://127.0.0.1:4774/mcp` sees the web, terminal, mobile and macOS sessions. Only browser sessions accept `dispatch`.

## macOS

Expo has no macOS target, so `apps/macos` is its own React Native app on [react-native-macos](https://github.com/microsoft/react-native-macos), adapted from effect-ui's `examples/ui/native-macos`. It shares only `@app/domain` with `apps/mobile`; its view is its own.

- The fork tracks React Native 0.83 while `apps/mobile` is on 0.88, so each app has its own React Native in its own `node_modules`.
- `macos/Counter-macOS/AppDelegate.swift` gives the window a Liquid Glass backdrop with `EffectUIWindow` (macOS 26; a vibrancy view before), which shows through the Counter's transparent background.
- Its Metro runs on port 8090, so it runs alongside the iOS app's on 8081. `react-native-macos`'s `run-macos` doesn't start Metro, and the app looks for it only at launch, so `pnpm macos` (`apps/macos/scripts/macos.sh`) starts Metro first, waits for it, then builds and opens the app; Metro stays in the foreground until Ctrl+C. When building from Xcode (`macos/Counter.xcworkspace`, scheme `Counter-macOS`), run `pnpm --filter @app/macos start` first and set `RCT_METRO_PORT=8090`.

The workbench is at `/__workbench/` while `pnpm web` runs, with one page per case in `apps/web/src/*.cases.ts`.

Effect UI ships with Effect 4.2: the core, the Html host, the kit and the testing tools are `effect/ui`, `effect/ui/html`, `effect/ui/kit` and `effect/ui/testing`, and the terminal host, native host and DevTools are the `@effect/ui-opentui`, `@effect/ui-native` and `@effect/ui-devtools` packages on npm. Their versions are listed once in `pnpm-workspace.yaml`.
