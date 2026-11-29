// The app's entry, in place of Expo's `registerRootComponent`: it mounts
// `Counter` on each surface native starts, with no React in the bundle.
//
// Networking globals are opt-in in React Native; the DevTools log needs
// `WebSocket`.
import "@effect/ui-native/networking";
import { MessageLog } from "@effect/ui";
import * as NativeApp from "@effect/ui-native/NativeApp";
import { Layer } from "effect";
import { Socket } from "effect/socket";
import { Counter } from "./Counter.ts";

// In development, send the log to the DevTools server `pnpm web` or `pnpm devtools` starts on
// 127.0.0.1:4774. The iOS simulator shares the Mac's loopback; an Android
// emulator needs `adb reverse tcp:4774 tcp:4774`.
//
// This is `DevToolsHeadless.layer()` written out. That helper builds its URL
// with `url.protocol = "ws:"`, which throws on React Native, whose `URL` has
// a getter for `protocol` and no setter.
const DevTools = MessageLog.socket("ws://127.0.0.1:4774/log", { host: "terminal" }).pipe(
  Layer.provide(Socket.layerWebSocketConstructorGlobal),
);

NativeApp.register(
  NativeApp.mount(Counter, {}).pipe(Layer.provide(__DEV__ ? DevTools : Layer.empty)),
);
