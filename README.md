# effect-ui-playground

Experiments with [Effect UI](https://github.com/Effect-TS/effect) (`effect/ui`) and its tools: one component's logic, three hosts.

```
packages/domain   Counter's Schemas, init and update: no host, no DOM
packages/ui-opentui-resume  Program resume (OSC 7577) for the OpenTUI app (see its README)
apps/web          Html view (Vite, Tailwind, effect/ui/kit), DevTools overlay, workbench
apps/tui          OpenTUI view for the terminal
apps/mobile       React Native view (Expo, Fabric, no React)
apps/macos        apps/mobile's sources on react-native-macos
```

Each app finishes the shared definition with its own view:

```ts
Html.component(CounterSpec).make({ init, update, view }); // apps/web
OpenTui.component(CounterSpec).make({ init, update, view }); // apps/tui
Native.component(CounterSpec).make({ init, update, view }); // apps/mobile, and apps/macos
```

## Commands

| Command                           | Does                                                                       |
| --------------------------------- | -------------------------------------------------------------------------- |
| `pnpm web`                        | Web app, plus the DevTools server and its MCP endpoint on `127.0.0.1:4774` |
| `pnpm devtools`                   | Only the DevTools server, for the terminal and mobile apps                 |
| `pnpm tui`                        | Terminal app (Node 26.4+ with `--experimental-ffi`; or `start:bun`)        |
| `pnpm ios`                        | Builds the iOS dev client, installs it on a simulator and starts Metro     |
| `pnpm macos`                      | Installs the pods, builds and opens the macOS app, and starts its Metro    |
| `pnpm test`                       | Story tests for the shared logic                                           |
| `pnpm typecheck` / `lint` / `fmt` | tsrs, oxlint with the Effect rules, oxfmt                                  |

Every app sends its message log to the same DevTools server, so an agent connected to `http://127.0.0.1:4774/mcp` sees the web, terminal, mobile and macOS sessions. Only browser sessions accept `dispatch`.

## macOS

Expo has no macOS target, so `apps/macos` is a separate React Native app on [react-native-macos](https://github.com/microsoft/react-native-macos), adapted from effect-ui's `examples/ui/native-macos`. Its `index.js` imports `apps/mobile/src/main.ts`, so both apps run the same `Counter`; only the native shells differ:

- The fork tracks React Native 0.83 while `apps/mobile` is on 0.88, so the app has its own `node_modules`. `metro.config.mjs` resolves the mobile sources' packages from it and swaps `react-native` for `react-native-macos`.
- `macos/Counter-macOS/AppDelegate.swift` gives the window a Liquid Glass backdrop with `EffectUIWindow` (macOS 26; a vibrancy view before), which shows through the Counter's transparent background.
- Its Metro runs on port 8090, so it runs alongside the iOS app's on 8081. `pnpm macos` builds with that port; when building from Xcode (`macos/Counter.xcworkspace`, scheme `Counter-macOS`), set `RCT_METRO_PORT=8090` and run `pnpm --filter @app/macos start`.

The workbench is at `/__workbench/` while `pnpm web` runs, with one page per case in `apps/web/src/*.cases.ts`.

Effect UI ships with Effect 4.2: the core, the Html host, the kit and the testing tools are `effect/ui`, `effect/ui/html`, `effect/ui/kit` and `effect/ui/testing`, and the terminal host, native host and DevTools are the `@effect/ui-opentui`, `@effect/ui-native` and `@effect/ui-devtools` packages on npm. Their versions are listed once in `pnpm-workspace.yaml`.
