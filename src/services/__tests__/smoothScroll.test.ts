import { describe, expect, it } from 'vitest'
import { createSmoothScroller, type ScrollAxisTarget } from '../smoothScroll'

function createFakeClock() {
  let time = 0
  let nextId = 1
  const queue = new Map<number, (now: number) => void>()

  return {
    now: () => time,
    requestFrame: (cb: (now: number) => void) => {
      const id = nextId++
      queue.set(id, cb)
      return id
    },
    cancelFrame: (id: number) => {
      queue.delete(id)
    },
    tick: (ms: number) => {
      time += ms
      const callbacks = [...queue.values()]
      queue.clear()
      for (const cb of callbacks) {
        cb(time)
      }
    },
  }
}

function makeTarget(initial: number, max: number): ScrollAxisTarget & { value: number } {
  const target = {
    value: initial,
    getScroll: () => target.value,
    getMaxScroll: () => max,
    setScroll: (next: number) => {
      target.value = next
    },
  }
  return target
}

describe('createSmoothScroller', () => {
  it('smoothly scrolls a single target on tap and settles at clamped goal', () => {
    const clock = createFakeClock()
    const scroller = createSmoothScroller({
      tapPx: 100,
      smoothing: 10,
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
    })

    const target = makeTarget(0, 250)
    scroller.startHold(1, [target])
    scroller.stopHold(1)

    for (let i = 0; i < 60; i++) {
      clock.tick(16)
    }

    expect(target.value).toBe(100)
    expect(scroller.isActive()).toBe(false)
  })

  it('accumulates rapid taps and clamps to maxScroll', () => {
    const clock = createFakeClock()
    const scroller = createSmoothScroller({
      tapPx: 100,
      smoothing: 10,
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
    })

    const target = makeTarget(50, 200)
    scroller.scrollBy(100, [target])
    scroller.scrollBy(100, [target])

    for (let i = 0; i < 60; i++) {
      clock.tick(16)
    }

    expect(target.value).toBe(200)
  })

  it('scrolls multiple split-view targets simultaneously and clamps each independently', () => {
    const clock = createFakeClock()
    const scroller = createSmoothScroller({
      tapPx: 120,
      smoothing: 10,
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
    })

    const left = makeTarget(100, 150)
    const right = makeTarget(0, 400)
    scroller.startHold(1, [left, right])
    scroller.stopHold(1)

    for (let i = 0; i < 60; i++) {
      clock.tick(16)
    }

    expect(left.value).toBe(150)
    expect(right.value).toBe(120)
    expect(scroller.isActive()).toBe(false)
  })

  it('continues scrolling while held past holdDelayMs and stops on stopHold', () => {
    const clock = createFakeClock()
    const scroller = createSmoothScroller({
      tapPx: 100,
      holdDelayMs: 160,
      holdSpeedPx: 1000,
      smoothing: 10,
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
    })

    const target = makeTarget(0, 1000)
    scroller.startHold(1, [target])

    for (let i = 0; i < 25; i++) {
      clock.tick(16)
    }
    const midValue = target.value
    expect(midValue).toBeGreaterThan(100)

    scroller.stopHold(1)
    for (let i = 0; i < 60; i++) {
      clock.tick(16)
    }
    expect(target.value).toBeGreaterThanOrEqual(midValue)
    expect(scroller.isActive()).toBe(false)
  })

  it('cancels animation immediately when cancel is called', () => {
    const clock = createFakeClock()
    const scroller = createSmoothScroller({
      tapPx: 100,
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
    })

    const target = makeTarget(0, 500)
    scroller.startHold(1, [target])
    clock.tick(16)
    const stoppedAt = target.value

    scroller.cancel()
    clock.tick(16)
    expect(target.value).toBe(stoppedAt)
    expect(scroller.isActive()).toBe(false)
  })
})
