import { describe, expect, it } from 'vitest'
import { useImageLightbox } from '../useImageLightbox'
import { isGitHubPrivateImageUrl } from '../useMarkdownDom'

describe('isGitHubPrivateImageUrl', () => {
  it('recognizes GitHub attachment and raw/private image hosts', () => {
    expect(
      isGitHubPrivateImageUrl(
        'https://github.com/user-attachments/assets/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
      ),
    ).toBe(true)
    expect(
      isGitHubPrivateImageUrl(
        'https://github.com/acme/stroll/assets/12345/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
      ),
    ).toBe(true)
    expect(
      isGitHubPrivateImageUrl('https://private-user-images.githubusercontent.com/123/456.png'),
    ).toBe(true)
    expect(isGitHubPrivateImageUrl('https://user-images.githubusercontent.com/123/456.png')).toBe(
      true,
    )
    expect(
      isGitHubPrivateImageUrl('https://raw.githubusercontent.com/acme/stroll/abc123/docs/img.png'),
    ).toBe(true)
    expect(
      isGitHubPrivateImageUrl('https://github.com/acme/stroll/blob/main/docs/img.png?raw=true'),
    ).toBe(true)
  })

  it('rejects non-GitHub or non-HTTPS URLs', () => {
    expect(isGitHubPrivateImageUrl('https://example.com/pic.png')).toBe(false)
    expect(isGitHubPrivateImageUrl('http://raw.githubusercontent.com/acme/repo/main/a.png')).toBe(
      false,
    )
    expect(isGitHubPrivateImageUrl('https://github.com/acme/stroll/pull/1')).toBe(false)
    expect(isGitHubPrivateImageUrl('not-a-url')).toBe(false)
  })
})

describe('useImageLightbox', () => {
  it('opens and closes lightbox state', () => {
    const { activeLightboxImage, openImageLightbox, closeImageLightbox } = useImageLightbox()
    closeImageLightbox()
    expect(activeLightboxImage.value).toBeNull()

    openImageLightbox({
      src: 'https://example.com/shot.png',
      originalUrl: 'https://example.com/shot.png',
      alt: 'Screenshot',
      title: 'Before fix',
    })
    expect(activeLightboxImage.value).toEqual({
      src: 'https://example.com/shot.png',
      originalUrl: 'https://example.com/shot.png',
      alt: 'Screenshot',
      title: 'Before fix',
    })

    closeImageLightbox()
    expect(activeLightboxImage.value).toBeNull()
  })
})
