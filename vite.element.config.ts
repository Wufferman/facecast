import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// Builds <facecast-viewer>, a standalone web component (like <model-viewer>) into
// public/facecast-viewer.min.js. Everything is inlined into one classic script.
/**
 * three's Draco/KTX2 loaders reference their decoders with new URL(..., import.meta.url),
 * which a library build inlines as ~2.5 MB of base64. The element always points the
 * loaders at decoders served next to the script instead, so drop those defaults.
 */
const stripDecoderUrls = {
  name: 'facecast-strip-decoder-urls',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (!/(DRACOLoader|KTX2Loader)\.js$/.test(id)) return null;
    return code.replace(/new URL\(\s*'[^']+',\s*import\.meta\.url\s*\)\.toString\(\)/g, "''");
  },
};

export default defineConfig({
  publicDir: false,
  plugins: [stripDecoderUrls],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    __FACECAST_VERSION__: JSON.stringify(pkg.version),
  },
  resolve: {
    alias: [{ find: /^\.\/step$/, replacement: fileURLToPath(new URL('./src/element/stepStub.ts', import.meta.url)) }],
  },
  build: {
    outDir: 'public',
    emptyOutDir: false,
    target: 'es2020',
    minify: true,
    lib: {
      entry: 'src/element/index.ts',
      name: 'FacecastViewer',
      formats: ['iife'],
      fileName: () => 'facecast-viewer.min.js',
    },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
