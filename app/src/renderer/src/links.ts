/**
 * Links in a text box, for the right-click menu's Remove link. PageBinder no longer makes links by
 * itself (see extensions.ts), but links arrive with pasted email or web content, and pages saved by
 * 1.2.5 hold links made as a web address was typed. Remove link takes a link off in full, keeping its
 * text and the text's other formatting.
 */
import { getMarkRange, type Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { TextSelection } from '@tiptap/pm/state'
import { domSelectionRange } from './formatPainter'

/** A whole link, as document positions. */
export interface LinkRange {
  from: number
  to: number
}

/**
 * The whole link under a right-click, from the element pressed. The browser has already worked out
 * what is under the pointer, so a press beside the link or past the end of its line finds nothing.
 */
export function linkAt(editor: Editor, target: Element): LinkRange | null {
  const a = target.closest('a')
  const type = editor.schema.marks['link']
  if (!a || !type || !editor.view.dom.contains(a)) return null
  let pos: number
  try {
    pos = editor.view.posAtDOM(a, 0)
  } catch {
    return null
  }
  const $pos = editor.state.doc.resolve(pos)
  const mark = $pos.parent.childAfter($pos.parentOffset).node?.marks.find((m) => m.type === type)
  // Matching the address keeps a neighbouring link to somewhere else out of the range.
  return (mark && getMarkRange($pos, type, mark.attrs)) || null
}

/**
 * Whether a right-button press lands inside the highlighted text of this text box, or in one of its
 * highlighted table cells. Only then is the menu about the highlight; a press elsewhere is about what
 * is under the pointer, as in a word processor. The browser's highlight is measured, as on Windows
 * spelling.ts does to decide whether to leave it alone (selectWordForReport).
 */
export function pressInHighlight(editor: Editor, target: Element, x: number, y: number): boolean {
  if ('forEachCell' in editor.state.selection) return !!target.closest('.selectedCell') && editor.view.dom.contains(target)
  if (!editor.isFocused) return false
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount || !editor.view.dom.contains(sel.anchorNode) || !editor.view.dom.contains(sel.focusNode)) return false
  return Array.from(sel.getRangeAt(0).getClientRects()).some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)
}

/** Every link the highlighted text touches, each in full; none when nothing is highlighted. */
export function linksInSelection(editor: Editor): LinkRange[] {
  const { state } = editor
  const type = state.schema.marks['link']
  if (!type) return []
  // The browser's highlight can be a moment ahead of the editor's own selection (see
  // domSelectionRange). Highlighted table cells are the editor's alone, one range per cell.
  const shown = editor.isFocused && state.selection instanceof TextSelection ? domSelectionRange(editor) : null
  const ranges = shown ? [shown] : state.selection.ranges.map((r) => ({ from: r.$from.pos, to: r.$to.pos }))
  const found = new Map<string, LinkRange>()
  for (const { from, to } of ranges) {
    if (from === to) continue
    state.doc.nodesBetween(from, to, (node, pos) => {
      const mark = node.isInline ? node.marks.find((m) => m.type === type) : undefined
      const range = mark && getMarkRange(state.doc.resolve(pos), type, mark.attrs)
      if (range) found.set(`${range.from}:${range.to}`, range)
      return true
    })
  }
  return [...found.values()]
}

/** Take these links off their text, as one undo step: a single Ctrl+Z puts them all back. */
export function removeLinks(editor: Editor, links: LinkRange[]): void {
  const { state, view } = editor
  const type = state.schema.marks['link']
  if (!type) return
  const tr = state.tr
  for (const { from, to } of links) {
    // The text can change while the menu is open (typing still reaches the text box), so a link is
    // taken off only if it is still the same whole link, never part of whatever moved into its place.
    // Removing a mark moves no text, so every range still holds after the one before it.
    if (to > tr.doc.content.size) continue
    const now = getMarkRange(tr.doc.resolve(from), type)
    if (now && now.from === from && now.to === to) tr.removeMark(from, to, type)
  }
  // Its own undo step even straight after typing, which would otherwise share one with it.
  if (tr.docChanged) view.dispatch(closeHistory(tr))
  // Back into the text at once, so Ctrl+Z straight away reaches this box's undo (the editor's focus
  // command waits for the next frame, and until then Ctrl+Z goes to the page's history).
  view.focus()
}
