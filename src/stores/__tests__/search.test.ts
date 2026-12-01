import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { useSearchStore } from '../search'

describe('useSearchStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('opens in file or pr scope and bumps focusNonce', () => {
    const search = useSearchStore()
    expect(search.open).toBe(false)

    search.openSearch('file', 'token')
    expect(search.open).toBe(true)
    expect(search.scope).toBe('file')
    expect(search.query).toBe('token')
    expect(search.focusNonce).toBe(1)

    search.openSearch('pr')
    expect(search.open).toBe(true)
    expect(search.scope).toBe('pr')
    expect(search.query).toBe('token')
    expect(search.focusNonce).toBe(2)
  })

  it('switches scope while open and resets activeIndex', () => {
    const search = useSearchStore()
    search.openSearch('file', 'foo')
    search.activeIndex = 3

    search.setScope('pr')
    expect(search.scope).toBe('pr')
    expect(search.activeIndex).toBe(0)
    expect(search.query).toBe('foo')
    expect(search.focusNonce).toBe(2)

    // No-op when scope is already active
    search.setScope('pr')
    expect(search.focusNonce).toBe(2)
  })

  it('records close mode and closes only when open', () => {
    const search = useSearchStore()
    search.close('cancel')
    expect(search.open).toBe(false)
    expect(search.lastCloseMode).toBe('dismiss')

    search.openSearch('file')
    search.close('cancel')
    expect(search.open).toBe(false)
    expect(search.lastCloseMode).toBe('cancel')

    search.openSearch('pr')
    search.close('confirm')
    expect(search.open).toBe(false)
    expect(search.lastCloseMode).toBe('confirm')
  })
})
