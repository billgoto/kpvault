/// <reference types="vite/client" />

import type { VaultApi } from '../../shared/api'

declare global {
  interface Window {
    api: VaultApi
  }
}

export {}
