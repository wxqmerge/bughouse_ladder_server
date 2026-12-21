import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Server src imports shared/*.ts with explicit `.js` specifiers (NodeNext
  // convention). Map them to the .ts source so tests never exercise the stale
  // compiled artifact compile-shared.js leaves next to the sources.
  resolve: {
    extensionAlias: { '.js': ['.ts', '.js'] },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['test/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
});
