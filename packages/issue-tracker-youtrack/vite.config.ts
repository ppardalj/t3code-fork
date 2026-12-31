import packageConfig from "../../vite.package.config.ts";

// package.json owns the `test` script, so the shared task of the same name stays out.
const { run: _cachedTestTask, ...config } = packageConfig;

export default config;
