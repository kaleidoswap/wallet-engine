import { defineConfig } from 'vite'

// The page loads rgb-lib-wasm from ./pkg (a wasm-pack --target web build of the
// kaleidoswap/rgb-lib-wasm branch with the swap calls), not from npm.
export default defineConfig({
  root: __dirname,
  server: { port: 5199, strictPort: true, fs: { allow: ['../..'] } },
  optimizeDeps: { exclude: ['./pkg/rgb_lib_wasm_bindings.js'] },
})
