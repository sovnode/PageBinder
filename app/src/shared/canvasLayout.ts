/**
 * Where the page sits in the editor's scroll area. From 1.2.6 the paper is centred in the space
 * beside the page list; View > Align Page Left puts it back at the left, laid out exactly as 1.2.5
 * did. Only the editor uses this: object positions stay measured from the paper's corner, so
 * page.json, page.html and printing are the same either way. Kept here, free of the DOM, so the
 * unit tests can load it.
 */

/** The room kept to the right of the paper, or of an object that reaches past it, in page pixels. */
export const CANVAS_RIGHT_ROOM = 160

export interface CanvasLayoutInput {
  /** The scroll area's width inside its padding, in screen pixels; 0 before it has been measured. */
  viewWidth: number
  /** The paper's width, in page pixels. */
  paperWidth: number
  /** The right edge of the object that reaches furthest right, in page pixels (0 on an empty page). */
  contentRight: number
  zoom: number
  /** View > Align Page Left. */
  alignLeft: boolean
}

/**
 * `offset` is the gap left of the page, in screen pixels; `canvasWidth` is the page area's width, in
 * page pixels. The offset comes from the paper, the zoom and the window only, never from the objects,
 * so the page never moves while an object is dragged past its edge (the object would leave the
 * pointer behind). It is a whole number of pixels, so text stays sharp. When the page is centred, the
 * room on its right shrinks to the gap on its left, so a page that fits the window brings no
 * sideways scroll bar. Zoomed in beyond the window, the page goes to the left with the full room, as
 * before.
 */
export function canvasLayout({ viewWidth, paperWidth, contentRight, zoom, alignLeft }: CanvasLayoutInput): { offset: number; canvasWidth: number } {
  const offset = alignLeft || viewWidth <= 0 ? 0 : Math.max(0, Math.floor((viewWidth - paperWidth * zoom) / 2))
  const room = offset > 0 ? Math.min(CANVAS_RIGHT_ROOM, Math.floor(offset / zoom)) : CANVAS_RIGHT_ROOM
  const canvasWidth = Math.max(paperWidth + room, contentRight > paperWidth ? contentRight + CANVAS_RIGHT_ROOM : 0)
  return { offset, canvasWidth }
}
