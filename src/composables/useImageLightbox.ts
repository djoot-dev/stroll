import { ref } from 'vue'

export interface LightboxImageState {
  src: string
  originalUrl?: string
  alt: string
  title?: string
}

const activeLightboxImage = ref<LightboxImageState | null>(null)

export function useImageLightbox() {
  function openImageLightbox(image: LightboxImageState) {
    if (!image.src) return
    activeLightboxImage.value = image
  }

  function closeImageLightbox() {
    activeLightboxImage.value = null
  }

  return {
    activeLightboxImage,
    openImageLightbox,
    closeImageLightbox,
  }
}
