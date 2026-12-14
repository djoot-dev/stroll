<script setup lang="ts">
import { ExternalLink, Maximize2, Minimize2, X, ZoomIn, ZoomOut } from '@lucide/vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useImageLightbox } from '@/composables/useImageLightbox'
import { openExternalUrl } from '@/services/native'

const { activeLightboxImage, closeImageLightbox } = useImageLightbox()

const ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2, 3]
const zoomMode = ref<'fit' | 'custom'>('fit')
const zoomScale = ref(1)
const naturalDims = ref<{ width: number; height: number } | null>(null)

const caption = computed(() => {
  const img = activeLightboxImage.value
  if (!img) return ''
  if (img.title && img.alt && img.title !== img.alt) {
    return `${img.alt} — ${img.title}`
  }
  return img.title || img.alt || 'Image preview'
})

const zoomLabel = computed(() =>
  zoomMode.value === 'fit' ? 'Fit' : `${Math.round(zoomScale.value * 100)}%`,
)

function resetZoom() {
  zoomMode.value = 'fit'
  zoomScale.value = 1
}

function toggleFitOrActual() {
  if (zoomMode.value === 'fit') {
    zoomMode.value = 'custom'
    zoomScale.value = 1
  } else {
    resetZoom()
  }
}

function zoomIn() {
  if (zoomMode.value === 'fit') {
    zoomMode.value = 'custom'
    zoomScale.value = 1.5
    return
  }
  const next = ZOOM_STEPS.find((s) => s > zoomScale.value)
  if (next) zoomScale.value = next
}

function zoomOut() {
  if (zoomMode.value === 'fit') {
    zoomMode.value = 'custom'
    zoomScale.value = 0.75
    return
  }
  const prev = [...ZOOM_STEPS].reverse().find((s) => s < zoomScale.value)
  if (prev) zoomScale.value = prev
}

function handleImageLoad(event: Event) {
  const el = event.target as HTMLImageElement | null
  if (el && el.naturalWidth > 0 && el.naturalHeight > 0) {
    naturalDims.value = { width: el.naturalWidth, height: el.naturalHeight }
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (!activeLightboxImage.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeImageLightbox()
  } else if (event.key === '+' || event.key === '=') {
    event.preventDefault()
    zoomIn()
  } else if (event.key === '-') {
    event.preventDefault()
    zoomOut()
  } else if (event.key === '0') {
    event.preventDefault()
    resetZoom()
  }
}

watch(activeLightboxImage, (next) => {
  resetZoom()
  naturalDims.value = null
  if (next) {
    window.addEventListener('keydown', handleKeydown, true)
  } else {
    window.removeEventListener('keydown', handleKeydown, true)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown, true)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="activeLightboxImage"
      role="dialog"
      aria-modal="true"
      :aria-label="caption"
      data-image-lightbox
      class="fixed inset-0 z-50 flex flex-col bg-black/80 backdrop-blur-xs"
      @click.self="closeImageLightbox"
    >
      <!-- Top bar -->
      <div
        class="flex shrink-0 items-center justify-between gap-4 border-b border-border/60 bg-canvas-subtle/95 px-4 py-2.5 text-xs"
      >
        <div class="flex min-w-0 items-center gap-2.5">
          <span class="truncate font-medium text-ink">{{ caption }}</span>
          <span
            v-if="naturalDims"
            class="shrink-0 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-[10.5px] text-ink-muted"
          >
            {{ naturalDims.width }} × {{ naturalDims.height }} px
          </span>
        </div>

        <div class="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            class="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-canvas text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
            title="Zoom out (-)"
            aria-label="Zoom out"
            @click="zoomOut"
          >
            <ZoomOut class="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            class="inline-flex h-7 min-w-12 items-center justify-center gap-1 rounded-lg border border-border bg-canvas px-2 font-mono text-[11px] text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
            :title="zoomMode === 'fit' ? 'Switch to 100% actual size' : 'Fit to viewport (0)'"
            @click="toggleFitOrActual"
          >
            <Maximize2 v-if="zoomMode === 'fit'" class="h-3 w-3" />
            <Minimize2 v-else class="h-3 w-3" />
            <span>{{ zoomLabel }}</span>
          </button>

          <button
            type="button"
            class="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-canvas text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
            title="Zoom in (+)"
            aria-label="Zoom in"
            @click="zoomIn"
          >
            <ZoomIn class="h-3.5 w-3.5" />
          </button>

          <button
            v-if="activeLightboxImage.originalUrl"
            type="button"
            class="ml-1 inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-canvas px-2.5 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
            title="Open original image in browser"
            @click="openExternalUrl(activeLightboxImage.originalUrl)"
          >
            <ExternalLink class="h-3 w-3" />
            <span>Open</span>
          </button>

          <button
            type="button"
            data-lightbox-close
            class="ml-1 inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-canvas text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
            title="Close (Esc)"
            aria-label="Close image preview"
            @click="closeImageLightbox"
          >
            <X class="h-4 w-4" />
          </button>
        </div>
      </div>

      <!-- Image viewport -->
      <div
        class="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6"
        @click.self="closeImageLightbox"
      >
        <img
          :src="activeLightboxImage.src"
          :alt="activeLightboxImage.alt"
          :title="activeLightboxImage.title"
          :class="
            zoomMode === 'fit'
              ? 'max-h-full max-w-full cursor-zoom-in rounded-lg border border-border/60 bg-canvas/40 object-contain shadow-2xl'
              : 'max-w-none cursor-zoom-out rounded-lg border border-border/60 bg-canvas/40 shadow-2xl'
          "
          :style="
            zoomMode === 'custom' && naturalDims
              ? {
                  width: `${Math.round(naturalDims.width * zoomScale)}px`,
                  height: `${Math.round(naturalDims.height * zoomScale)}px`,
                }
              : zoomMode === 'custom'
                ? { transform: `scale(${zoomScale})`, transformOrigin: 'center center' }
                : undefined
          "
          @load="handleImageLoad"
          @click.stop="toggleFitOrActual"
        />
      </div>
    </div>
  </Teleport>
</template>
