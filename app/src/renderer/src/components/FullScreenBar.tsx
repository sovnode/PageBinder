import type { JSX } from 'react'
import { useEffect, useRef, useState } from 'react'

/**
 * A way out of full screen on Windows (and Linux). There Electron hides the menu bar in full screen
 * and Windows shows no title bar, so F11 was the only way out. Resting the pointer at the very top
 * edge shows a small bar with an Exit full screen button, and entering full screen shows it for a
 * few seconds with a reminder. macOS shows its own menu bar at the top in full screen, so nothing
 * is shown there. Escape is left alone: it already closes dialogs and menus and leaves a text box.
 * It is mounted beside the ErrorBoundary (main.tsx), so the way out stays on the Welcome screen and
 * even on the crash screen.
 */
const SHOWN_HERE = !navigator.userAgent.includes('Macintosh')
/** How long the reminder shows on entering full screen. */
const HINT_MS = 4000
/**
 * How long the pointer rests at the top edge before the bar comes, as browsers do for their own way
 * out of full screen. A quick move up to the toolbar often overshoots to the edge, and the bar must
 * not then slide over the button being aimed at.
 */
const OPEN_MS = 300
/** A short grace after the pointer leaves the bar. */
const HIDE_MS = 400
/**
 * A longer one after it leaves the edge strip: the pointer may have reached the edge far from the
 * centre, and has a long way to go along it to the bar.
 */
const EDGE_HIDE_MS = 1000

export function FullScreenBar(): JSX.Element | null {
  const [full, setFull] = useState(false)
  const [open, setOpen] = useState(false)
  const [hint, setHint] = useState(false)
  // Whether the pointer is on the edge strip or the bar: the reminder never vanishes from under it.
  const inside = useRef(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    if (!SHOWN_HERE) return
    // The state at start covers a reload while in full screen; a change heard first is newer.
    let heard = false
    void window.pagebinder.fullScreen.get().then((on) => {
      if (!heard) setFull(on)
    })
    return window.pagebinder.fullScreen.onChange((on) => {
      heard = true
      clearTimeout(hideTimer.current)
      clearTimeout(openTimer.current)
      inside.current = false
      setFull(on)
      setOpen(on)
      setHint(on)
    })
  }, [])

  useEffect(() => {
    if (!hint) return
    const t = setTimeout(() => {
      if (inside.current) return
      setOpen(false)
      setHint(false)
    }, HINT_MS)
    return () => clearTimeout(t)
  }, [hint])

  useEffect(
    () => () => {
      clearTimeout(hideTimer.current)
      clearTimeout(openTimer.current)
    },
    []
  )

  // The pointer on the bar: it stays.
  const enter = (): void => {
    inside.current = true
    clearTimeout(hideTimer.current)
    setOpen(true)
  }
  // The pointer at the top edge: the bar comes once it has rested there, or stays if already shown.
  const enterEdge = (): void => {
    inside.current = true
    clearTimeout(hideTimer.current)
    clearTimeout(openTimer.current)
    if (!open) openTimer.current = setTimeout(() => setOpen(true), OPEN_MS)
  }
  const leave = (ms: number): void => {
    inside.current = false
    clearTimeout(openTimer.current)
    clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => {
      setOpen(false)
      setHint(false)
    }, ms)
  }

  if (!SHOWN_HERE || !full) return null
  return (
    <>
      {/* Only a pointer with no button pressed opens the bar, so dragging an object to the top does not. */}
      <div
        className="fullscreen-edge"
        onMouseEnter={(e) => {
          if (e.buttons === 0) enterEdge()
        }}
        onMouseDown={() => clearTimeout(openTimer.current)}
        onMouseLeave={() => leave(EDGE_HIDE_MS)}
      />
      {open && (
        <div className={`fullscreen-bar${hint ? ' hint' : ''}`} role="toolbar" aria-label="Full screen" onMouseEnter={enter} onMouseLeave={() => leave(HIDE_MS)}>
          {hint && <span className="fullscreen-hint">Press F11 or move the pointer to the top to exit full screen</span>}
          {/* Pressing the button leaves the caret where it was, in the text box being typed in. */}
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => void window.pagebinder.fullScreen.leave()}>
            Exit full screen
          </button>
          <span className="muted small">F11</span>
        </div>
      )}
    </>
  )
}
