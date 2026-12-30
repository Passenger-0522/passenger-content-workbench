import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/redaction-rules.local.json*', '**/data/**', '**/backups/**'],
    },
    watch: {
      ignored: ['**/data/**', '**/backups/**', '**/redaction-rules.local.json*'],
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
});
