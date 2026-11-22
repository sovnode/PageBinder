import type { JSX } from 'react'
import { useEffect, useRef, useState } from 'react'

/**
 * A way out of full screen on Windows (and Linux). There Electron hides the menu bar in full screen
 * and Windows shows no title bar, so F11 was the only way out. Moving the pointer to the very top
 * edge shows a small bar with an Exit full screen button, and entering full screen shows it for a
 * few seconds with a reminder. macOS shows its own menu bar at the top in full screen, so nothing
 * is shown there. Escape is left alone: it already closes dialogs and menus and leaves a text box.
 * It is mounted beside the ErrorBoundary (main.tsx), so the way out stays on the Welcome screen and
 * even on the crash screen.
 */
const SHOWN_HERE = !navigator.userAgent.includes('Macintosh')
/** How long the reminder shows on entering full screen. */
const HINT_MS = 4000
/** A short grace after the pointer leaves, so moving from the edge strip into the bar keeps it open. */
const HIDE_MS = 400

export function FullScreenBar(): JSX.Element | null {
  const [full, setFull] = useState(false)
  const [open, setOpen] = useState(false)
  const [hint, setHint] = useState(false)
  // Whether the pointer is on the edge strip or the bar: the reminder never vanishes from under it.
  const inside = useRef(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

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

  useEffect(() => () => clearTimeout(hideTimer.current), [])

  const enter = (): void => {
    inside.current = true
    clearTimeout(hideTimer.current)
    setOpen(true)
  }
  const leave = (): void => {
    inside.current = false
    clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => {
      setOpen(false)
      setHint(false)
    }, HIDE_MS)
  }

  if (!SHOWN_HERE || !full) return null
  return (
    <>
      {/* Only a pointer with no button pressed opens the bar, so dragging an object to the top does not. */}
      <div
        className="fullscreen-edge"
        onMouseEnter={(e) => {
          if (e.buttons === 0) enter()
        }}
        onMouseLeave={leave}
      />
      {open && (
        <div className={`fullscreen-bar${hint ? ' hint' : ''}`} role="toolbar" aria-label="Full screen" onMouseEnter={enter} onMouseLeave={leave}>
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
