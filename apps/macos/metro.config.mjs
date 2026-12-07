import { NativeMetro } from "@effect/ui-native/node";
import { getDefaultConfig, mergeConfig } from "@react-native/metro-config";
// Metro loads this config with plain Node, outside any Effect.
// oxlint-disable-next-line effecttsgo/node-builtin-import
import * as Path from "node:path";

// Watch the workspace root for @app/domain and pnpm's store. React Native's
// CLI swaps `react-native` for `react-native-macos` when it loads this config.
export default NativeMetro.withEffectUi(
  mergeConfig(getDefaultConfig(import.meta.dirname), {
    watchFolders: [Path.resolve(import.meta.dirname, "../..")],
  }),
  // A release pre-bundles the CLI's `--entry-file`, index.js.
  { platforms: ["macos"] },
);
