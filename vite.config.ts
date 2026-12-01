/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages serves the app from /facecast/. Override with BASE_PATH for other hosts.
const base = process.env.BASE_PATH ?? (process.env.GITHUB_ACTIONS ? '/facecast/' : '/');

export default defineConfig({
  base,
  plugins: [react()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
