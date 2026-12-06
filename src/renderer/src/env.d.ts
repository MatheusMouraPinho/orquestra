/// <reference types="vite/client" />
import type { OrquestraApi } from '@shared/types'

declare global {
  interface Window {
    api: OrquestraApi
  }
}

export {}
