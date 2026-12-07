import { NativeMetro } from "@effect/ui-native/node";
import { getDefaultConfig, mergeConfig } from "@react-native/metro-config";
// Metro loads this config with plain Node, outside any Effect.
// oxlint-disable-next-line effecttsgo/node-builtin-import
import * as Path from "node:path";

const root = Path.resolve(import.meta.dirname, "../..");
const mobileSrc = Path.resolve(import.meta.dirname, "../mobile/src");
const entry = Path.join(import.meta.dirname, "index.js");

// The sources live in apps/mobile, whose node_modules has React Native 0.88:
// resolve their packages from this app instead, as if index.js imported them.
const fromThisApp = (context) =>
  context.originModulePath.startsWith(mobileSrc)
    ? { ...context, originModulePath: entry }
    : context;

// The CLI swaps `react-native` for `react-native-macos` with a resolveRequest
// of its own, which this config's replaces, so the swap is repeated here.
const forkFor = (moduleName, platform) =>
  platform === "macos" && /^react-native(?:\/|$)/.test(moduleName)
    ? moduleName.replace("react-native", "react-native-macos")
    : moduleName;

export default NativeMetro.withEffectUi(
  mergeConfig(getDefaultConfig(import.meta.dirname), {
    watchFolders: [root],
    resolver: {
      nodeModulesPaths: [Path.join(import.meta.dirname, "node_modules")],
      resolveRequest: (context, moduleName, platform) =>
        moduleName.startsWith(".")
          ? context.resolveRequest(context, moduleName, platform)
          : context.resolveRequest(fromThisApp(context), forkFor(moduleName, platform), platform),
    },
  }),
  // A release pre-bundles the CLI's `--entry-file`, index.js.
  { platforms: ["macos"] },
);
