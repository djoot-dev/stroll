import { defineStore } from 'pinia'
import { ref } from 'vue'

export type ToastTone = 'default' | 'pine' | 'terra' | 'ochre'

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface ToastItem {
  id: number
  message: string
  tone: ToastTone
  action?: ToastAction
}

export interface ShowToastOptions {
  tone?: ToastTone
  durationMs?: number
  action?: ToastAction
}

export const useToastStore = defineStore('toast', () => {
  const toasts = ref<ToastItem[]>([])
  let nextId = 1
  const timers = new Map<number, ReturnType<typeof setTimeout>>()

  function dismiss(id: number) {
    const timer = timers.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      timers.delete(id)
    }
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }

  function show(message: string, options: ShowToastOptions = {}): number {
    const id = nextId++
    const durationMs = options.durationMs ?? 3200
    const item: ToastItem = {
      id,
      message,
      tone: options.tone ?? 'default',
      action: options.action,
    }

    // Keep stack compact (max 3 visible)
    while (toasts.value.length >= 3) {
      const oldest = toasts.value[0]
      if (oldest) dismiss(oldest.id)
      else break
    }

    toasts.value.push(item)

    if (durationMs > 0) {
      const timer = setTimeout(() => {
        dismiss(id)
      }, durationMs)
      timers.set(id, timer)
    }

    return id
  }

  function clearAll() {
    for (const timer of timers.values()) {
      clearTimeout(timer)
    }
    timers.clear()
    toasts.value = []
  }

  return {
    toasts,
    show,
    dismiss,
    clearAll,
  }
})
