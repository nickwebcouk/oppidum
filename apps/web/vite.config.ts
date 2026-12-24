import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Remove `theme_color` from the built manifest (see the manifest comment above). */
function stripManifestThemeColor(): Plugin {
  return {
    name: 'oppidum-strip-manifest-theme-color',
    enforce: 'post',
    writeBundle(options) {
      const file = path.join(options.dir || path.resolve(here, 'dist'), 'manifest.webmanifest');
      if (!fs.existsSync(file)) return;
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      if ('theme_color' in manifest) {
        delete manifest.theme_color;
        fs.writeFileSync(file, JSON.stringify(manifest));
      }
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['icons/icon.svg', 'icons/apple-touch-icon.png'],
      manifest: {
        name: 'Oppidum',
        short_name: 'Oppidum',
        description: 'Our family hub: Today, Tasks, Calendar and Lists.',
        // Placeholder stripped from the emitted manifest by stripManifestThemeColor():
        // Chrome for Android colours an installed PWA's system navigation bar from the
        // manifest theme_color (baked into the WebAPK on install/update), which clashes
        // with the user's chosen colour theme. Omitting it keeps the bottom system bar
        // neutral/platform-default; <meta name="theme-color"> (set in themeBoot.ts /
        // context.tsx) colours the status bar and browser chrome dynamically instead.
        theme_color: '#FFF4DC',
        background_color: '#FFF4DC',
        display: 'standalone',
        orientation: 'portrait-primary',
        start_url: '/today',
        scope: '/',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/feeds\//, /^\/display(?:\/|$)/, /^\/manual(?:\.html)?$/],
        runtimeCaching: [
          {
            urlPattern: /^\/api\//,
            handler: 'NetworkOnly',
          },
          {
            urlPattern: /^\/feeds\//,
            handler: 'NetworkOnly',
          },
        ],
      },
    }),
    stripManifestThemeColor(),
  ],
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      '/api': { target: 'http://127.0.0.1:6774', changeOrigin: false },
      '/feeds': { target: 'http://127.0.0.1:6774', changeOrigin: false },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
