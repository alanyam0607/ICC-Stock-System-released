import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { GoogleGenAI } from "@google/genai";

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
      plugins: [
        react(),
        {
          name: 'gemini-api',
          configureServer(server) {
            server.middlewares.use(async (req, res, next) => {
              if (req.url === '/api/gemini/analyze' && req.method === 'POST') {
                let body = '';
                req.on('data', chunk => { body += chunk; });
                req.on('end', async () => {
                  try {
                    const { prompt, config } = JSON.parse(body);
                    const apiKey = process.env.GEMINI_API_KEY;

                    if (!apiKey) {
                      res.statusCode = 500;
                      res.end(JSON.stringify({ error: "GEMINI_API_KEY is not configured on the server." }));
                      return;
                    }

                    const ai = new GoogleGenAI({ apiKey });
                    const response = await ai.models.generateContent({
                      model: "gemini-3-flash-preview",
                      contents: prompt,
                      config: config
                    });

                    res.setHeader('Content-Type', 'application/json');
                    res.end(JSON.stringify({ text: response.text }));
                  } catch (error: any) {
                    console.error("Gemini API Error:", error);
                    res.statusCode = 500;
                    res.end(JSON.stringify({ error: error.message || "Internal Server Error" }));
                  }
                });
              } else {
                next();
              }
            });
          }
        }
      ],
      define: {
        // API keys are now handled by the backend server
      },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});