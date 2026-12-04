import { getCurrentInstance, onBeforeUnmount, onMounted } from 'vue'
import { isModKey } from '@/services/shortcuts'

export interface UseDiffKeyboardOptions {
  /** Called when Mod+F is pressed (without Shift or Alt). */
  onOpenSearch: () => void
  /** Returns whether the symbol hover popover is currently open. */
  isHoverOpen: () => boolean
  /** Returns the current hover drill-down stack depth. */
  hoverStackDepth: () => number
  /** Closes the hover popover immediately. */
  onCloseHover: () => void
  /** Pops one level from the hover drill-down stack. */
  onPopHover: () => void
}

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    (typeof HTMLInputElement !== 'undefined' && target instanceof HTMLInputElement) ||
    (typeof HTMLTextAreaElement !== 'undefined' && target instanceof HTMLTextAreaElement) ||
    (target as HTMLElement | null)?.isContentEditable === true
  )
}

/**
 * Registers diff-viewer keyboard shortcuts (`Mod+F` for find-in-file,
 * `Escape` to dismiss the hover popover, and `Backspace` to pop hover
 * drill-down breadcrumbs when not typing in an editable field).
 */
export function useDiffKeyboard(options: UseDiffKeyboardOptions) {
  function handleKeydown(e: KeyboardEvent) {
    if (isModKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      options.onOpenSearch()
      return
    }

    if (!options.isHoverOpen()) return

    if (e.key === 'Escape') {
      options.onCloseHover()
      return
    }

    if (
      e.key === 'Backspace' &&
      options.hoverStackDepth() > 1 &&
      !isEditableTarget(e.target)
    ) {
      e.preventDefault()
      options.onPopHover()
    }
  }

  if (getCurrentInstance()) {
    onMounted(() => {
      window.addEventListener('keydown', handleKeydown)
    })

    onBeforeUnmount(() => {
      window.removeEventListener('keydown', handleKeydown)
    })
  }

  return {
    handleKeydown,
  }
}
