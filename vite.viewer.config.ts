import { defineConfig } from 'vite';

// Builds the standalone runtime that is inlined into exported HTML viewers.
// Output goes to public/ so both the dev server and the production build serve it.
export default defineConfig({
  publicDir: false,
  // The runtime is a plain browser script: no Node globals.
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'public',
    emptyOutDir: false,
    target: 'es2022',
    minify: true,
    lib: {
      entry: 'src/viewer/runtime.ts',
      name: 'FacecastViewer',
      formats: ['iife'],
      fileName: () => 'facecast-runtime.js',
    },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
