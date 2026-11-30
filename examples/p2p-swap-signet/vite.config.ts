import { defineConfig } from 'vite'

// The page loads rgb-lib-wasm from ./pkg (a wasm-pack --target web build of the
// kaleidoswap/rgb-lib-wasm branch with the swap calls), not from npm.
export default defineConfig({
  root: __dirname,
  server: {
    port: 5199,
    strictPort: true,
    fs: { allow: ['../..'] },
    // our signet esplora sends a CORS origin browsers refuse ('*' in quotes): serve it same-origin
    proxy: {
      '/esplora': {
        target: 'https://esplora.signet-next.kaleidoswap.com',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/esplora/, ''),
      },
    },
  },
  optimizeDeps: { exclude: ['./pkg/rgb_lib_wasm_bindings.js'] },
})
