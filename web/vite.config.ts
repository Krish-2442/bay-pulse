import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
    plugins: [react(), tailwindcss()],
    server: {
        port: 5173,
        strictPort: true,
        // Same-origin /api, like the Cloudflare Pages proxy in production: first-party refresh
        // cookie, no CORS.
        // The queue dashboard rides the same origin so its path-scoped session cookie is sent.
        proxy: {
            '/api': 'http://localhost:4000',
            '/admin/queues': 'http://localhost:4000',
        },
    },
    preview: {
        port: 4173,
        strictPort: true,
    },
});
