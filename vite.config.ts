import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Relative asset paths so the build works at any URL, e.g. https://<you>.github.io/<repo>/
  base: './',
  server: {
    port: 5173,
    host: true, // reachable from your phone on the same Wi-Fi
  },
});
