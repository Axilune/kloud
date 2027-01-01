import { restoreAppearance } from './appearance'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { RouterProvider } from '@tanstack/react-router'
import { router } from './router'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'

// Browsers leave this out on plain HTTP pages, such as http://192.0.2.1:8080.
if (!('randomUUID' in crypto))
  Object.defineProperty(crypto, 'randomUUID', {
    value: () => {
      const bytes = (crypto as Crypto).getRandomValues(new Uint8Array(16))
      bytes[6] = (bytes[6]! & 15) | 64
      bytes[8] = (bytes[8]! & 63) | 128
      return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'))
        .join('')
        .replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
    },
  })

restoreAppearance()
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>,
)
