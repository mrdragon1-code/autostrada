import './style.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App'
import { NoticeProvider } from './parts/ui'

const root = document.getElementById('app')
if (root) {
  createRoot(root).render(
    <StrictMode>
      <NoticeProvider>
        <App />
      </NoticeProvider>
    </StrictMode>,
  )
}
