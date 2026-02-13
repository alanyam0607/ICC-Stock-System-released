import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// 定義 __dirname 以支援 ESM
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');
    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
      },
      plugins: [react()],
      define: {
        // 直接寫入提供的 API KEY 以確保 AI 功能正常運作
        'process.env.API_KEY': JSON.stringify('AIzaSyBBX2SgPyi1jmt2lGW5Vq6mueFgbXVFbXk'),
        'process.env.GEMINI_API_KEY': JSON.stringify('AIzaSyBBX2SgPyi1jmt2lGW5Vq6mueFgbXVFbXk')
      },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});