// Metro compiles the workspace's TypeScript sources (@app/domain and
// apps/mobile/src). React Native's preset runs Flow's type stripper, which
// rejects TypeScript's `declare` class fields, so TypeScript's own runs first.
// The kit's `export * as` also needs a separate transform.
// Copied from effect-ui's examples/native-macos.
module.exports = (api) => {
  api.cache(true);
  const preset = require.resolve("@react-native/babel-preset");
  return {
    presets: [preset],
    plugins: [require.resolve("@babel/plugin-transform-export-namespace-from")],
    overrides: [
      {
        test: (file) => file !== undefined && file.endsWith(".ts"),
        plugins: [
          [
            require.resolve("@babel/plugin-transform-typescript", { paths: [preset] }),
            { allowDeclareFields: true, allowNamespaces: true },
          ],
        ],
      },
    ],
  };
};
