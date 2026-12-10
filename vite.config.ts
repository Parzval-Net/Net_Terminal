import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), tailwindcss()],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // El aviso de Vite apunta a sitios web, donde un chunk grande es más tiempo de descarga. En Tauri los
  // archivos van dentro del binario y se leen del disco local: no hay red ni caché que ganar al partirlos.
  // Los dos que pasan de 1.000 kB son el chunk principal (~1,04 MB, se carga entero al arrancar de todos
  // modos) y elk (~1,5 MB, diseño automático de diagramas Mermaid, que ya se carga solo al usarse).
  // Separar un chunk de vendor no reduce lo que se evalúa al iniciar; el tope queda sobre ambos para que
  // el aviso vuelva a servir si algo crece de verdad.
  build: { chunkSizeWarningLimit: 1600 },
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
