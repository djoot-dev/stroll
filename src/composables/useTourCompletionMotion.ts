import { ref, watch } from 'vue'
import { useReviewStore } from '@/stores/review'

export function useTourCompletionMotion(surfaceKey: () => string | null) {
  const review = useReviewStore()
  const play = ref(false)

  watch(
    [() => review.tourCompletionSequence, () => review.isTourComplete, surfaceKey],
    ([sequence, complete, surface], [previousSequence, , previousSurface]) => {
      if (!complete || !surface || surface !== previousSurface || sequence < previousSequence) {
        play.value = false
      } else if (sequence > previousSequence) {
        play.value =
          typeof window !== 'undefined' &&
          !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      }
    },
  )

  return play
}
