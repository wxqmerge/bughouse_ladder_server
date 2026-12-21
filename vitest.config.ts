import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/cypress/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
    // Tests must exercise shared/*.ts SOURCES, not the gitignored compiled
    // *.js artifacts compile-shared.js leaves next to them. Default Vite
    // extension order tries .js first, so extensionless shared imports (and
    // explicit `X.js` specifiers from server-side code) silently resolved to
    // stale artifacts. Prefer .ts/.tsx; keep .js as fallback.
    extensions: ['.ts', '.tsx', '.mjs', '.js', '.jsx', '.json'],
    extensionAlias: { '.js': ['.ts', '.js'] },
  },
});
