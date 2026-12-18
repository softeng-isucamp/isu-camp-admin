import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules') || id.endsWith('.css')) return
          if (id.includes('/leaflet/') || id.includes('/react-leaflet/') || id.includes('/@react-leaflet/')) {
            return 'vendor-leaflet'
          }
          if (id.includes('/recharts/') || id.includes('/d3-') || id.includes('/victory-vendor/') || id.includes('/react-smooth/') || id.includes('/recharts-scale/')) {
            return 'vendor-recharts'
          }
          if (id.includes('/@tanstack/')) {
            return 'vendor-query'
          }
          if (id.includes('/zod/')) {
            return 'vendor-zod'
          }
          if (id.includes('/react-dom/') || id.includes('/react-router') || id.includes('/scheduler/') || id.includes('/node_modules/react/')) {
            return 'vendor-react'
          }
        },
      },
    },
  },
})
