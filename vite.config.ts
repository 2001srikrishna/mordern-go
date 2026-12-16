import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Builds one self-contained dist/index.html (JS + CSS inlined).
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  test: { include: ['tests/**/*.test.ts'] },
} as never);
