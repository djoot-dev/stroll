export interface ScrollAxisTarget {
  getScroll: () => number
  getMaxScroll: () => number
  setScroll: (value: number) => void
}

export interface SmoothScrollerOptions {
  tapPx?: number
  holdSpeedPx?: number
  holdDelayMs?: number
  smoothing?: number
  requestFrame?: (cb: (now: number) => void) => number
  cancelFrame?: (id: number) => void
  now?: () => number
}

interface TargetState {
  target: ScrollAxisTarget
  current: number
  goal: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/**
 * Smooth exponential-eased scroller supporting tap + hold-to-scroll across
 * one or more scroll targets (e.g. unified diff or left/right split tracks).
 */
export function createSmoothScroller(options: SmoothScrollerOptions = {}) {
  const tapPx = options.tapPx ?? 100
  const holdSpeedPx = options.holdSpeedPx ?? 950
  const holdDelayMs = options.holdDelayMs ?? 160
  const smoothing = options.smoothing ?? 10
  const requestFrame =
    options.requestFrame ?? ((cb: (now: number) => void) => requestAnimationFrame(cb))
  const cancelFrame = options.cancelFrame ?? ((id: number) => cancelAnimationFrame(id))
  const getNow = options.now ?? (() => performance.now())

  let states: TargetState[] = []
  let rafId: number | null = null
  let lastFrameTime = 0
  let heldDirection: -1 | 0 | 1 = 0
  let holdStartTime = 0

  function cancel() {
    if (rafId !== null) {
      cancelFrame(rafId)
      rafId = null
    }
    states = []
    heldDirection = 0
  }

  function step(now: number) {
    if (states.length === 0) {
      cancel()
      return
    }

    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000))
    lastFrameTime = now

    const remaining: TargetState[] = []
    const factor = 1 - Math.exp(-smoothing * dt)

    for (const state of states) {
      const maxScroll = Math.max(0, state.target.getMaxScroll())
      if (heldDirection !== 0 && now - holdStartTime >= holdDelayMs) {
        state.goal = clamp(state.goal + heldDirection * holdSpeedPx * dt, 0, maxScroll)
      } else {
        state.goal = clamp(state.goal, 0, maxScroll)
      }

      const diff = state.goal - state.current
      if (Math.abs(diff) < 0.25 && heldDirection === 0) {
        state.target.setScroll(state.goal)
        continue
      }

      state.current += diff * factor
      state.target.setScroll(state.current)
      remaining.push(state)
    }

    states = remaining
    if (states.length > 0) {
      rafId = requestFrame(step)
    } else {
      rafId = null
    }
  }

  function startAnimation() {
    if (rafId === null && states.length > 0) {
      lastFrameTime = getNow()
      rafId = requestFrame(step)
    }
  }

  function scrollBy(delta: number, targets: ScrollAxisTarget[]) {
    if (targets.length === 0) return

    const existingTargets = new Set(states.map((s) => s.target))
    for (const target of targets) {
      const maxScroll = Math.max(0, target.getMaxScroll())
      if (maxScroll <= 0) continue

      if (!existingTargets.has(target)) {
        const current = target.getScroll()
        states.push({
          target,
          current,
          goal: clamp(current + delta, 0, maxScroll),
        })
      } else {
        const state = states.find((s) => s.target === target)
        if (state) {
          state.goal = clamp(state.goal + delta, 0, maxScroll)
        }
      }
    }

    startAnimation()
  }

  function startHold(direction: -1 | 1, targets: ScrollAxisTarget[]) {
    heldDirection = direction
    holdStartTime = getNow()
    scrollBy(direction * tapPx, targets)
  }

  function stopHold(direction?: -1 | 1) {
    if (direction === undefined || direction === heldDirection) {
      heldDirection = 0
    }
  }

  function isActive(): boolean {
    return rafId !== null || states.length > 0 || heldDirection !== 0
  }

  return {
    scrollBy,
    startHold,
    stopHold,
    cancel,
    isActive,
  }
}
