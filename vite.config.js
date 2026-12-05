import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    exclude: ['maplibre-gl']
  },
  server: {
    watch: {
      ignored: ['**/mobile/**', '**/android/**', '**/server/data/**', '**/.planning/**']
    }
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(process.cwd(), 'index.html'),
        customer: resolve(process.cwd(), 'customer.html'),
        provider: resolve(process.cwd(), 'provider.html'),
        driver: resolve(process.cwd(), 'driver.html'),
        admin: resolve(process.cwd(), 'admin.html')
      },
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-icons': ['lucide-react'],
          'vendor-maps': ['leaflet', 'maplibre-gl'],
          'vendor-socket': ['socket.io-client']
        }
      }
    }
  }
});
