import { defineConfig } from 'vite';
export default defineConfig({root:'src/renderer',base:'./',server:{port:5173,strictPort:true},build:{outDir:'../../.vite/renderer/main_window',emptyOutDir:true}});
