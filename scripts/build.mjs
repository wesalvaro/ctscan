import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_ICON_SVG, renderAppIconPng } from './icons.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(rootDir, 'src');
const distDir = path.join(rootDir, 'dist');
const emptyStub = path.join(__dirname, 'empty-stub.js');

const CSP_PWA =
  "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src 'self' blob: data:; manifest-src 'self'; worker-src 'self'; connect-src 'self';";

const CSP_OFFLINE =
  "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src blob: data:; connect-src 'none';";

function findEsbuildBin() {
  try {
    const p = execFileSync('which', ['esbuild'], { encoding: 'utf8' }).trim();
    if (p) return p;
  } catch {
    // fall through
  }
  const local = path.join(rootDir, 'node_modules', '.bin', 'esbuild');
  if (fs.existsSync(local)) return local;
  throw new Error(
    'esbuild binary not found in PATH or node_modules/.bin (run inside `nix develop`)'
  );
}

function buildManifestJson() {
  return JSON.stringify(
    {
      id: './',
      name: 'CT Volume Viewer',
      short_name: 'CT Viewer',
      description:
        'Offline 3D DICOM CT scan volume renderer and multi-planar slicer.',
      start_url: './',
      scope: './',
      display: 'standalone',
      orientation: 'any',
      background_color: '#0b0d10',
      theme_color: '#12151a',
      categories: ['medical', 'utilities'],
      icons: [
        {
          src: './icon-192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: './icon-192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'maskable',
        },
        {
          src: './icon-512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: './icon-512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
      ],
      file_handlers: [
        {
          action: './',
          accept: {
            'application/dicom': ['.dcm', '.dicom', '.ima'],
            'application/zip': ['.zip'],
          },
        },
      ],
    },
    null,
    2
  );
}

function buildServiceWorkerJs(cacheVersion) {
  return `const CACHE_NAME = 'ct-volume-viewer-${cacheVersion}';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
  './icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('ct-volume-viewer-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Offline-first with background refresh for the installed app shell
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
`;
}

function buildOnce() {
  const t0 = performance.now();
  const esbuild = findEsbuildBin();

  // Inline OpenJPEG WASM as base64 so JPEG 2000 DICOMs decode 100% offline over file://
  const wasmPath = path.join(
    rootDir,
    'node_modules',
    '@cornerstonejs',
    'codec-openjpeg',
    'dist',
    'openjpegwasm_decode.wasm'
  );
  const wasmB64 = fs.existsSync(wasmPath)
    ? fs.readFileSync(wasmPath).toString('base64')
    : '';

  // Bundle TypeScript -> classic IIFE JS (works cleanly over both https:// and file://)
  const jsOut = execFileSync(
    esbuild,
    [
      path.join(srcDir, 'main.ts'),
      '--bundle',
      '--format=iife',
      '--target=es2022',
      '--minify',
      '--platform=browser',
      `--alias:fs=${emptyStub}`,
      `--alias:path=${emptyStub}`,
    ],
    {
      cwd: rootDir,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    }
  );

  // Minify CSS
  const cssOut = execFileSync(
    esbuild,
    [path.join(srcDir, 'styles.css'), '--bundle', '--minify'],
    {
      cwd: rootDir,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    }
  );

  const wasmPrefix = `var __OPENJPEG_WASM_B64__=${JSON.stringify(wasmB64)};\n`;
  const safeJs = (wasmPrefix + jsOut).replace(/<\/script>/gi, '<\\/script>');
  const safeCss = cssOut.replace(/<\/style>/gi, '<\\/style>');

  const iconSvgDataUri = `data:image/svg+xml,${encodeURIComponent(APP_ICON_SVG.replace(/\s+/g, ' ').trim())}`;
  const template = fs.readFileSync(path.join(srcDir, 'index.html'), 'utf8');

  const assembleHtml = (isPwa) => {
    const headTags = isPwa
      ? [
          `<meta http-equiv="Content-Security-Policy" content="${CSP_PWA}">`,
          `<link rel="icon" type="image/svg+xml" href="${iconSvgDataUri}">`,
          `<link rel="manifest" href="./manifest.webmanifest">`,
          `<link rel="apple-touch-icon" sizes="180x180" href="./apple-touch-icon.png">`,
        ].join('\n  ')
      : [
          `<meta http-equiv="Content-Security-Policy" content="${CSP_OFFLINE}">`,
          `<link rel="icon" type="image/svg+xml" href="${iconSvgDataUri}">`,
        ].join('\n  ');

    return template
      .split('<!--__HEAD_META__-->')
      .join(headTags)
      .split('/*__INLINE_CSS__*/')
      .join(safeCss.trim())
      .split('/*__INLINE_JS__*/')
      .join(safeJs.trim());
  };

  const pwaHtml = assembleHtml(true);
  const offlineHtml = assembleHtml(false);
  const cacheVersion = crypto
    .createHash('sha256')
    .update(pwaHtml)
    .digest('hex')
    .slice(0, 10);

  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, 'index.html'), pwaHtml, 'utf8');
  fs.writeFileSync(path.join(distDir, 'ct-volume-viewer.html'), offlineHtml, 'utf8');
  fs.writeFileSync(path.join(distDir, 'manifest.webmanifest'), buildManifestJson(), 'utf8');
  fs.writeFileSync(path.join(distDir, 'sw.js'), buildServiceWorkerJs(cacheVersion), 'utf8');
  fs.writeFileSync(path.join(distDir, 'icon.svg'), APP_ICON_SVG, 'utf8');

  // Generate PNG icons (skip re-rasterizing in watch mode if already present)
  const iconSpecs = [
    ['icon-192.png', 192],
    ['icon-512.png', 512],
    ['apple-touch-icon.png', 180],
  ];
  for (const [name, size] of iconSpecs) {
    const p = path.join(distDir, name);
    if (!fs.existsSync(p) || !process.argv.includes('--watch')) {
      fs.writeFileSync(p, renderAppIconPng(size));
    }
  }

  const kb = (Buffer.byteLength(pwaHtml, 'utf8') / 1024).toFixed(1);
  const ms = Math.round(performance.now() - t0);
  console.log(
    `Built dist/index.html + PWA assets + dist/ct-volume-viewer.html (${kb} KB, sw=${cacheVersion}) in ${ms} ms`
  );
}

buildOnce();

if (process.argv.includes('--watch')) {
  console.log('Watching src/ for changes…');
  let timer = null;
  fs.watch(srcDir, { recursive: true }, () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        buildOnce();
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
      }
    }, 80);
  });
}
