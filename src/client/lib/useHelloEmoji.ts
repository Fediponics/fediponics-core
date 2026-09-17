import React from 'react'

export function useHelloEmoji(): {
  onHello: ((e: React.MouseEvent<HTMLElement>) => void) | undefined
  handleSseMessage: ((payload: Record<string, unknown>) => void) | undefined
} {
  return { onHello: undefined, handleSseMessage: undefined }
}
