import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // In dev the agent API runs separately; same-origin in production
    // (the agent server serves the built SPA).
    proxy: {
      '/api': 'http://localhost:8787',
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Maps for the source map upload (.github/workflows/upload-admin-sourcemaps.yml),
    // never referenced from a bundle; the Dockerfile deletes them from the image.
    sourcemap: 'hidden',
  },
});
