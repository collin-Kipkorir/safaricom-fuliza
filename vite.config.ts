import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { paylorApiPlugin } from './src/server/vitePlugin';

export default defineConfig({
  plugins: [react(), paylorApiPlugin()],
  server: { port: 5173, open: true }
});