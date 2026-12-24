import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(rootDir, 'src');
const distDir = path.join(rootDir, 'dist');
const emptyStub = path.join(__dirname, 'empty-stub.js');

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

  // Bundle TypeScript -> classic IIFE JS (works cleanly over file:// with zero CORS issues)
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

  const template = fs.readFileSync(path.join(srcDir, 'index.html'), 'utf8');
  const html = template
    .split('/*__INLINE_CSS__*/')
    .join(safeCss.trim())
    .split('/*__INLINE_JS__*/')
    .join(safeJs.trim());

  fs.mkdirSync(distDir, { recursive: true });
  const outPath = path.join(distDir, 'index.html');
  fs.writeFileSync(outPath, html, 'utf8');

  const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
  const ms = Math.round(performance.now() - t0);
  console.log(`Built ${path.relative(rootDir, outPath)} (${kb} KB) in ${ms} ms`);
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
