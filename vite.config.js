import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
    plugins: [
        tailwindcss(),
    ],
    publicDir: false,
    base: '/build/',
    build: {
        outDir: 'public/build',
        emptyOutDir: false,
        manifest: true,
        rollupOptions: {
            input: {
                app: path.resolve(__dirname, 'resources/js/app.js'),
                graficos: path.resolve(__dirname, 'resources/js/graficos.js'),
                styles: path.resolve(__dirname, 'resources/css/app.css'),
            },
            output: {
                entryFileNames: '[name].js',
                chunkFileNames: 'chunks/[name]-[hash].js',
                assetFileNames: (assetInfo) => {
                    if (assetInfo.name === 'styles.css' || assetInfo.name === 'app.css') {
                        return 'app.css';
                    }
                    return 'assets/[name]-[hash][extname]';
                },
            },
        },
    },
});
