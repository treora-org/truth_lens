import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { truthLensApiPlugin } from './plugins/truthLensApi'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), truthLensApiPlugin()],
})
