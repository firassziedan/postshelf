import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The scripts run Vite from the repository root, so the web app's folder is named explicitly.
const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root,
  plugins: [react(), tailwindcss()],
  // Source maps let a console trace from the built app (the one `npm start` serves) be read as source. The browser
  // fetches them only while its developer tools are open, and they hold no library data: only the app's code.
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: true },
  server: {
    // The API only accepts the dev server's origin on port 5173 (see allowedOrigins in server/src/config.ts).
    port: 5173,
    strictPort: true,
    // The app and its API proxy share this one origin, so nothing needs CORS; Vite's default would answer
    // pages on other localhost origins and let them read the library through the proxy.
    cors: false,
    // The same anti-framing and no-sniffing headers the API server sends (server/src/http/security.ts).
    headers: {
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
    },
    proxy: {
      // `changeOrigin` rewrites Host to 127.0.0.1:4317, the only Host the API accepts besides localhost:4317. `xfwd`
      // names the browser's address in `x-forwarded-for`: the API takes passwords and PostShelf Bridge's pairing only from this
      // Mac, and through the proxy every request would otherwise look like this Mac's, a phone's through `vite --host` too.
      // It also names the Host the browser opened in `x-forwarded-host`: the API lets a browser store answers only on a
      // page at a loopback name (`mayStore` in server/src/http/security.ts).
      '/api': { target: 'http://127.0.0.1:4317', changeOrigin: true, xfwd: true },
    },
  },
});
