import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { DEFAULT_API_BASE_URL, parseApiBaseUrl } from './src/lib/env.ts';

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');

  // Fail the build early on a malformed API URL instead of shipping a broken bundle.
  parseApiBaseUrl(env.VITE_API_BASE_URL);
  if (command === 'build' && mode === 'production' && !env.VITE_API_BASE_URL) {
    console.warn(
      `[gatemcp] VITE_API_BASE_URL is not set; the build will call ${DEFAULT_API_BASE_URL}. ` +
        'Set it to the public backend URL for deployments.',
    );
  }

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    server: { port: 5173, strictPort: true },
    preview: { port: 4173, strictPort: true },
    test: {
      environment: 'jsdom',
      include: ['src/**/*.test.{ts,tsx}'],
      setupFiles: ['./src/test/setup.ts'],
      restoreMocks: true,
    },
  };
});
