/// <reference types="vite/client" />

import type { CodingDocApi } from '@shared/types'

declare global {
  interface Window {
    codingdoc: CodingDocApi
    MonacoEnvironment?: {
      getWorker(workerId: string, label: string): Worker
    }
  }
}

export {}
