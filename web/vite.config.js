import { defineConfig } from 'vite';
// Relative Pfade, damit die Seite unter https://<name>.github.io/<repo>/ funktioniert
export default defineConfig({
  base: './',
  build: { outDir: 'dist', target: 'es2022', chunkSizeWarningLimit: 3000 },
});
