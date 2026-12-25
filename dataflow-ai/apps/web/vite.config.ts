import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    port: 5173,
    strictPort: true,
    // Listen on every IPv4 address: http://127.0.0.1:5173 keeps working on this computer, and customers' phones on the
    // same Wi-Fi can open table menus, chat and pay links at http://<this computer's LAN IP>:5173.
    host: '0.0.0.0',
    proxy: { '/api': { target: process.env.VITE_API_PROXY ?? 'http://localhost:4000', changeOrigin: false } },
  },
  preview: { port: 4173, proxy: { '/api': { target: process.env.VITE_API_PROXY ?? 'http://localhost:4000' } } },
  build: { sourcemap: true, chunkSizeWarningLimit: 1500 },
});
