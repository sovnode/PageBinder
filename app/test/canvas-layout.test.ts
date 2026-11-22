import { describe, it, expect } from 'vitest'
import { canvasLayout, CANVAS_RIGHT_ROOM } from '../src/shared/canvasLayout'

// Letter, A4, legal and tabloid sides at 96 pixels an inch, portrait and landscape.
const PAPERS = [816, 794, 1056, 1123, 1344]
const ZOOMS = [0.25, 0.5, 0.9, 1, 1.1, 1.5, 2, 4]
const VIEWS = Array.from({ length: 60 }, (_, i) => i * 37)

/** How 1.2.5 sized the page area, with the page always at the left. */
const old = (paperWidth: number, contentRight: number): number => Math.max(paperWidth, contentRight) + 160

describe('where the page sits in the editor', () => {
  it('Align Page Left lays the page out exactly as 1.2.5 did', () => {
    for (const paperWidth of PAPERS)
      for (const zoom of ZOOMS)
        for (const viewWidth of VIEWS)
          for (const contentRight of [0, 300, paperWidth - 1, paperWidth, paperWidth + 1, paperWidth + 500]) {
            expect(canvasLayout({ viewWidth, paperWidth, contentRight, zoom, alignLeft: true })).toEqual({ offset: 0, canvasWidth: old(paperWidth, contentRight) })
          }
  })

  it('before the window is measured, the page is laid out as 1.2.5 did', () => {
    expect(canvasLayout({ viewWidth: 0, paperWidth: 816, contentRight: 456, zoom: 1, alignLeft: false })).toEqual({ offset: 0, canvasWidth: 976 })
  })

  it('centres the paper, on whole pixels, with no sideways scroll bar while the objects are on the paper', () => {
    // The default 1280-pixel window on Windows, and a wider one.
    expect(canvasLayout({ viewWidth: 978, paperWidth: 816, contentRight: 456, zoom: 1, alignLeft: false })).toEqual({ offset: 81, canvasWidth: 897 })
    expect(canvasLayout({ viewWidth: 1000, paperWidth: 816, contentRight: 0, zoom: 1, alignLeft: false })).toEqual({ offset: 92, canvasWidth: 908 })
    expect(canvasLayout({ viewWidth: 1250, paperWidth: 816, contentRight: 0, zoom: 1, alignLeft: false })).toEqual({ offset: 217, canvasWidth: 976 })
    for (const paperWidth of PAPERS)
      for (const zoom of ZOOMS)
        for (const viewWidth of VIEWS) {
          const { offset, canvasWidth } = canvasLayout({ viewWidth, paperWidth, contentRight: paperWidth, zoom, alignLeft: false })
          expect(Number.isInteger(offset)).toBe(true)
          expect(canvasWidth).toBeGreaterThanOrEqual(paperWidth)
          expect(canvasWidth).toBeLessThanOrEqual(paperWidth + CANVAS_RIGHT_ROOM)
          if (offset > 0) {
            // The paper's centre is within a pixel of the view's, and the page area fits the view.
            expect(Math.abs(offset + (paperWidth * zoom) / 2 - viewWidth / 2)).toBeLessThanOrEqual(1)
            expect(offset + canvasWidth * zoom).toBeLessThanOrEqual(viewWidth)
          }
        }
  })

  it('keeps the page still while an object is dragged past its right edge', () => {
    const at = (contentRight: number): { offset: number; canvasWidth: number } => canvasLayout({ viewWidth: 978, paperWidth: 816, contentRight, zoom: 1, alignLeft: false })
    for (const contentRight of [0, 500, 816, 817, 900, 1200, 2000]) expect(at(contentRight).offset).toBe(81)
    // Past the paper, the page area reaches 160 pixels beyond the object, as in 1.2.5.
    expect(at(900).canvasWidth).toBe(1060)
    expect(at(2000).canvasWidth).toBe(2160)
  })

  it('zoomed in beyond the window, the page goes to the left with the full room, as in 1.2.5', () => {
    expect(canvasLayout({ viewWidth: 978, paperWidth: 816, contentRight: 456, zoom: 2, alignLeft: false })).toEqual({ offset: 0, canvasWidth: 976 })
    expect(canvasLayout({ viewWidth: 816, paperWidth: 816, contentRight: 0, zoom: 1, alignLeft: false })).toEqual({ offset: 0, canvasWidth: 976 })
    // At half size the same window has room to centre it, with the full room on the right.
    expect(canvasLayout({ viewWidth: 978, paperWidth: 816, contentRight: 456, zoom: 0.5, alignLeft: false })).toEqual({ offset: 285, canvasWidth: 976 })
  })
})
