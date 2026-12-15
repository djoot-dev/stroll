import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useToastStore } from '@/stores/toast'

describe('useToastStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('adds and auto-dismisses a toast after durationMs', () => {
    const store = useToastStore()
    store.show('Review draft saved', { tone: 'pine', durationMs: 2000 })
    expect(store.toasts).toHaveLength(1)
    expect(store.toasts[0]?.message).toBe('Review draft saved')

    vi.advanceTimersByTime(1999)
    expect(store.toasts).toHaveLength(1)

    vi.advanceTimersByTime(1)
    expect(store.toasts).toHaveLength(0)
  })

  it('caps visible toasts at 3 by evicting the oldest', () => {
    const store = useToastStore()
    store.show('One')
    store.show('Two')
    store.show('Three')
    store.show('Four')

    expect(store.toasts.map((t) => t.message)).toEqual(['Two', 'Three', 'Four'])
  })

  it('dismisses a specific toast immediately', () => {
    const store = useToastStore()
    const id = store.show('Marked reviewed')
    store.dismiss(id)
    expect(store.toasts).toHaveLength(0)
  })
})
