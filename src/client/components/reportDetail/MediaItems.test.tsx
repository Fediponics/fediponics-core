// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { getScaledBlur, ImageMediaItem, VideoMediaItem } from './MediaItems.tsx'
import type { MediaAttachment } from './types.ts'

function media(overrides: Partial<MediaAttachment> = {}): MediaAttachment {
  return {
    id: 'm1',
    type: 'image',
    url: 'https://test.social/media/full.png',
    preview_url: 'https://test.social/media/preview.png',
    description: 'a cat',
    ...overrides,
  }
}

describe('getScaledBlur', () => {
  it('scales and rounds to one decimal place', () => {
    expect(getScaledBlur(4, 0.5)).toBe(2)
    expect(getScaledBlur(3, 1)).toBe(3)
    expect(getScaledBlur(1, 0.33)).toBe(0.3)
  })

  it('returns 0 for zero blur', () => {
    expect(getScaledBlur(0, 2)).toBe(0)
  })
})

describe('ImageMediaItem', () => {
  it('links to the full media url and uses the description as alt text', () => {
    render(<ImageMediaItem m={media({ description: 'a cat' })} pageBlurLevel={0} imageSettings={{}} toggleImageSetting={vi.fn()} />)
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://test.social/media/full.png')
    expect(screen.getByRole('img')).toHaveAttribute('alt', 'a cat')
  })

  it('defaults to grayscale ("B&W") when no setting exists for this image', () => {
    render(<ImageMediaItem m={media()} pageBlurLevel={0} imageSettings={{}} toggleImageSetting={vi.fn()} />)
    expect(screen.getByTitle('Click to show color')).toHaveTextContent('B&W')
  })

  it('shows "Color" when grayscale is off', () => {
    render(<ImageMediaItem m={media()} pageBlurLevel={0} imageSettings={{ m1: { grayscale: false } }} toggleImageSetting={vi.fn()} />)
    expect(screen.getByTitle('Click to grayscale')).toHaveTextContent('Color')
  })

  it('calls toggleImageSetting with the media id on click', async () => {
    const toggleImageSetting = vi.fn()
    render(<ImageMediaItem m={media({ id: 'm42' })} pageBlurLevel={0} imageSettings={{}} toggleImageSetting={toggleImageSetting} />)
    await userEvent.click(screen.getByTitle('Click to show color'))
    expect(toggleImageSetting).toHaveBeenCalledWith('m42', 'grayscale')
  })

  it('unblurs on hover and reblurs on mouse leave', () => {
    render(<ImageMediaItem m={media()} pageBlurLevel={4} imageSettings={{}} toggleImageSetting={vi.fn()} />)
    const img = screen.getByRole('img')
    expect(img.style.filter).toContain('blur(4px)')

    fireEvent.mouseEnter(screen.getByTitle('Hover to unblur'))
    expect(img.style.filter).toContain('blur(0px)')

    fireEvent.mouseLeave(screen.getByTitle('Hover to unblur'))
    expect(img.style.filter).toContain('blur(4px)')
  })
})

describe('VideoMediaItem', () => {
  it('renders the poster and source url', () => {
    render(<VideoMediaItem m={media({ url: 'https://test.social/v.mp4', preview_url: 'https://test.social/poster.png' })} pageBlurLevel={0} imageSettings={{}} toggleImageSetting={vi.fn()} />)
    const video = document.querySelector('video')!
    expect(video).toHaveAttribute('poster', 'https://test.social/poster.png')
    expect(video.querySelector('source')).toHaveAttribute('src', 'https://test.social/v.mp4')
  })

  it('starts muted with a mute icon and calls play() on the Play button', async () => {
    const playSpy = vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    render(<VideoMediaItem m={media()} pageBlurLevel={0} imageSettings={{}} toggleImageSetting={vi.fn()} />)
    expect(screen.getByText('🔇')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '▶ Play' }))
    expect(playSpy).toHaveBeenCalledOnce()
    playSpy.mockRestore()
  })

  it('reflects native play/pause events in the button label', () => {
    render(<VideoMediaItem m={media()} pageBlurLevel={0} imageSettings={{}} toggleImageSetting={vi.fn()} />)
    const video = document.querySelector('video')!
    fireEvent.play(video)
    expect(screen.getByRole('button', { name: '⏸ Pause' })).toBeInTheDocument()
    fireEvent.pause(video)
    expect(screen.getByRole('button', { name: '▶ Play' })).toBeInTheDocument()
  })

  it('toggles mute and shows the corresponding icon', async () => {
    render(<VideoMediaItem m={media()} pageBlurLevel={0} imageSettings={{}} toggleImageSetting={vi.fn()} />)
    const video = document.querySelector('video')! as HTMLVideoElement
    await userEvent.click(screen.getByText('🔇'))
    expect(video.muted).toBe(false)
    expect(screen.getByText('🔊')).toBeInTheDocument()
  })

  it('unmutes when the volume slider is moved above 0', () => {
    render(<VideoMediaItem m={media()} pageBlurLevel={0} imageSettings={{}} toggleImageSetting={vi.fn()} />)
    const video = document.querySelector('video')! as HTMLVideoElement
    const slider = screen.getByRole('slider')
    fireEvent.change(slider, { target: { value: '0.5' } })
    expect(video.volume).toBe(0.5)
    expect(video.muted).toBe(false)
    expect(screen.getByText('🔊')).toBeInTheDocument()
  })

  it('toggles grayscale via the B&W/Color button', async () => {
    const toggleImageSetting = vi.fn()
    render(<VideoMediaItem m={media({ id: 'm7' })} pageBlurLevel={0} imageSettings={{}} toggleImageSetting={toggleImageSetting} />)
    await userEvent.click(screen.getByTitle('Click to show color'))
    expect(toggleImageSetting).toHaveBeenCalledWith('m7', 'grayscale')
  })

  it('toggles the standalone blur button', async () => {
    render(<VideoMediaItem m={media()} pageBlurLevel={4} imageSettings={{}} toggleImageSetting={vi.fn()} />)
    expect(screen.getByTitle('Click to unblur')).toHaveTextContent('Blur')
    await userEvent.click(screen.getByTitle('Click to unblur'))
    expect(screen.getByTitle('Click to blur')).toHaveTextContent('Unblur')
  })
})
