import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

const pwaManifest = {
  id: '/',
  name: 'THOR_ISO ESH Compliance',
  short_name: 'THOR_ISO',
  description: 'Enterprise SHE / EHS Compliance, Safety KPIs & License To Operate platform built for Construction sites.',
  theme_color: '#4CAF50',
  background_color: '#11161C',
  display: 'standalone' as const,
  orientation: 'any' as const,
  start_url: '/',
  scope: '/',
  categories: ['business', 'productivity', 'utilities'],
  icons: [
    {
      src: '/pwa-192x192.png',
      sizes: '192x192',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: '/pwa-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: '/pwa-maskable-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable',
    },
  ],
};

export default defineConfig(() => {
  const hmrDisabled = process.env.DISABLE_HMR === 'true';
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png'],
        manifest: pwaManifest,
        workbox: {
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,jpg,jpeg,svg,woff,woff2}'],
          navigateFallbackDenylist: [/^\/api\//, /^\/\.well-known\//],
          runtimeCaching: [
            {
              urlPattern: /^\/api\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          // vite-plugin-pwa's dev entry calls import.meta.hot.send(), which throws in Vite 8 when hmr is false
          enabled: !hmrDisabled,
          type: 'module',
        },
      }),
      ...(hmrDisabled
        ? [
            {
              name: 'pwa-dev-manifest-no-hmr',
              apply: 'serve' as const,
              transform(code: string, id: string) {
                if (!/vite[\\/]dist[\\/]client[\\/]client\.mjs/.test(id)) return null;
                const startMarker = 'const transport = normalizeModuleRunnerTransport(';
                const endMarker = '\nlet willUnload = false;';
                const startIdx = code.indexOf(startMarker);
                const endIdx = startIdx === -1 ? -1 : code.indexOf(endMarker, startIdx);
                if (startIdx === -1 || endIdx === -1) return null;
                return {
                  code:
                    code.slice(0, startIdx) +
                    'const transport = normalizeModuleRunnerTransport({ connect() {}, disconnect() {}, send() {} });' +
                    code.slice(endIdx),
                  map: null,
                };
              },
              transformIndexHtml(html: string) {
                if (html.includes('rel="manifest"')) return html;
                return html.replace('</head>', '  <link rel="manifest" href="/manifest.webmanifest">\n  </head>');
              },
              configureServer(server: {
                middlewares: {
                  use: (fn: (req: { url?: string }, res: { statusCode: number; setHeader: (k: string, v: string) => void; end: (s: string) => void }, next: () => void) => void) => void;
                };
              }) {
                server.middlewares.use((req, res, next) => {
                  if (req.url === '/manifest.webmanifest') {
                    res.statusCode = 200;
                    res.setHeader('Content-Type', 'application/manifest+json');
                    res.end(JSON.stringify(pwaManifest, null, 2));
                    return;
                  }
                  if (req.url?.startsWith('/@vite-plugin-pwa/pwa-entry-point-loaded')) {
                    res.statusCode = 200;
                    res.setHeader('Content-Type', 'application/javascript');
                    res.end('export default function registerDevSW() {}\n');
                    return;
                  }
                  next();
                });
              },
            },
          ]
        : []),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      sourcemap: false,
      minify: true,
      chunkSizeWarningLimit: 750,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 30,
              },
              {
                name: 'vendor-firebase',
                test: /node_modules[\\/](firebase|@firebase)[\\/]/,
                priority: 25,
              },
              {
                name: 'vendor-pdf',
                test: /node_modules[\\/](jspdf|jspdf-autotable|fflate|html2canvas)[\\/]/,
                priority: 20,
              },
              {
                name: 'vendor-ui',
                test: /node_modules[\\/](lucide-react|motion|framer-motion|qrcode)[\\/]/,
                priority: 15,
              },
            ],
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
