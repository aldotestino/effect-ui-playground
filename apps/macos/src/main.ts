// The app's entry: it mounts `Counter` on each surface native starts, with no
// React in the bundle. index.js imports it, as react-native-macos's CLI and
// AppDelegate look for an `index` bundle.
//
// Networking globals are opt-in in React Native; the DevTools log needs
// `WebSocket`.
import "@effect/ui-native/networking";
import * as DevToolsHeadless from "@effect/ui-devtools/DevToolsHeadless";
import * as NativeApp from "@effect/ui-native/NativeApp";
import { Layer } from "effect";
import { Counter } from "./Counter.ts";

// In development, send the log to the DevTools server `pnpm web` or
// `pnpm devtools` starts on 127.0.0.1:4774, on this Mac's loopback.
NativeApp.register(
  NativeApp.mount(Counter, {}).pipe(
    Layer.provide(__DEV__ ? DevToolsHeadless.layer({ host: "native" }) : Layer.empty),
  ),
);
