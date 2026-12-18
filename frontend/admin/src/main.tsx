import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router-dom'
import 'leaflet/dist/leaflet.css'
import './styles.css'
import { App } from './App'

// Recover automatically once when a lazy chunk hash is stale after a new deploy.
const PRELOAD_RELOAD_KEY = 'kumpas_preload_reload_at'
window.addEventListener('vite:preloadError', (event) => {
  try {
    const last = Number(sessionStorage.getItem(PRELOAD_RELOAD_KEY) ?? 0)
    if (Date.now() - last > 30_000) {
      sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(Date.now()))
      event.preventDefault()
      window.location.reload()
    }
  } catch {
    // Ignore storage failures and let the route error boundary handle recovery.
  }
})

const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      retry: false,
    },
  },
})
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><QueryClientProvider client={client}><BrowserRouter><App /></BrowserRouter></QueryClientProvider></React.StrictMode>)
