/**
 * Links in a text box, as in Microsoft Office: Add link (Insert > Link…, Ctrl+K, or Add link… on the
 * right-click menu), Edit link, Open link (Ctrl+click, Cmd+click on macOS), Copy link, and Remove
 * link. PageBinder never makes a link by itself (see extensions.ts), but links arrive with pasted
 * email or web content, and pages saved by 1.2.5 hold links made as a web address was typed. Every
 * link is the same link mark 1.2.5 saved, with the same attributes, so 1.2.5 opens pages with new
 * links unchanged.
 */
import { getMarkRange, type Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import type { Mark, Node as PMNode } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
import { wordBounds } from '@shared/linkAddress'
import { domSelectionRange } from './formatPainter'

/** A whole link, as document positions. */
export interface LinkRange {
  from: number
  to: number
}

/** A whole link and the address it goes to. */
export interface LinkInfo extends LinkRange {
  href: string
}

/** macOS: Cmd+click opens a link and Cmd is the key named in its tip (Ctrl+click is a right-click there). */
export const IS_MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Macintosh')

const hrefOf = (mark: Mark): string => String(mark.attrs['href'] ?? '')

/**
 * The whole link under the pointer, from the element pressed or hovered, with its address. The
 * browser has already worked out what is under the pointer, so a press beside the link or past the
 * end of its line finds nothing.
 */
export function linkUnder(view: EditorView, target: Element): LinkInfo | null {
  const a = target.closest('a')
  const type = view.state.schema.marks['link']
  if (!a || !type || !view.dom.contains(a)) return null
  let pos: number
  try {
    pos = view.posAtDOM(a, 0)
  } catch {
    return null
  }
  const $pos = view.state.doc.resolve(pos)
  const mark = $pos.parent.childAfter($pos.parentOffset).node?.marks.find((m) => m.type === type)
  // Matching the address keeps a neighbouring link to somewhere else out of the range.
  const range = mark && getMarkRange($pos, type, mark.attrs)
  return mark && range ? { ...range, href: hrefOf(mark) } : null
}

/** The whole link under a right-click (see linkUnder). */
export function linkAt(editor: Editor, target: Element): LinkRange | null {
  const link = linkUnder(editor.view, target)
  return link ? { from: link.from, to: link.to } : null
}

/**
 * Whether a right-button press lands inside the highlighted text of this text box, or in one of its
 * highlighted table cells. Only then is the menu about the highlight; a press elsewhere is about what
 * is under the pointer, as in a word processor (the caret moves there). The browser's highlight is
 * measured, as on Windows spelling.ts does to decide whether to leave it alone (selectWordForReport).
 * A press beside highlighted text, past the end of a highlighted line, counts as in it too, as in a
 * word processor: the place in the text it lands on is inside the highlight.
 */
export function pressInHighlight(editor: Editor, target: Element, x: number, y: number): boolean {
  if ('forEachCell' in editor.state.selection) return !!target.closest('.selectedCell') && editor.view.dom.contains(target)
  if (!editor.isFocused) return false
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount || !editor.view.dom.contains(sel.anchorNode) || !editor.view.dom.contains(sel.focusNode)) return false
  if (Array.from(sel.getRangeAt(0).getClientRects()).some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return true
  const at = editor.view.dom.contains(target) ? editor.view.posAtCoords({ left: x, top: y }) : null
  const shown = highlightedRanges(editor)[0]
  return !!at && !!shown && shown.from < at.pos && at.pos <= shown.to
}

/**
 * The highlighted text, or the caret, as document ranges. The browser's highlight can be a moment
 * ahead of the editor's own selection (see domSelectionRange). Highlighted table cells are the
 * editor's alone, one range per cell.
 */
export function highlightedRanges(editor: Editor): LinkRange[] {
  const { state } = editor
  const shown = editor.isFocused && state.selection instanceof TextSelection ? domSelectionRange(editor) : null
  return shown ? [shown] : state.selection.ranges.map((r) => ({ from: r.$from.pos, to: r.$to.pos }))
}

/** Every link the highlighted text touches, each in full; none when nothing is highlighted. */
export function linksInSelection(editor: Editor): LinkRange[] {
  const { state } = editor
  const type = state.schema.marks['link']
  if (!type) return []
  const found = new Map<string, LinkRange>()
  for (const { from, to } of highlightedRanges(editor)) {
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

/** The address of the link that starts at this position. */
export function linkHref(editor: Editor, link: LinkRange): string {
  const type = editor.state.schema.marks['link']
  const $pos = editor.state.doc.resolve(link.from)
  const mark = type && $pos.parent.childAfter($pos.parentOffset).node?.marks.find((m) => m.type === type)
  return mark ? hrefOf(mark) : ''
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
  if (tr.docChanged) dispatchOwnStep(view, tr)
  // Back into the text at once, so Ctrl+Z straight away reaches this box's undo (the editor's focus
  // command waits for the next frame, and until then Ctrl+Z goes to the page's history).
  view.focus()
}

/**
 * A change that is an undo step of its own: not joined to the typing just before it, nor to the
 * typing straight after it (the editor joins changes made within half a second of each other). A
 * transaction with no change ends the step, so one Ctrl+Z after typing on undoes only the typing.
 */
function dispatchOwnStep(view: EditorView, tr: Transaction): void {
  view.dispatch(closeHistory(tr))
  view.dispatch(closeHistory(view.state.tr))
}

/* ---------- the link dialog: Add link and Edit link ---------- */

/**
 * What the link dialog acts on, taken when it opens: the editor's highlight is not kept while the
 * dialog has the keyboard, and the text may change meanwhile (Edit > Undo still reaches the box).
 */
export interface LinkTarget {
  editor: Editor
  /** The document when the dialog opened, to make sure the text is still where it was. */
  doc: PMNode
  /** The text the link goes on; a single empty range is the caret, where the link's text goes in. */
  ranges: LinkRange[]
  /** The link being edited, and its address. */
  link?: LinkInfo
  /**
   * The text, offered as Text to show: highlighted text within one paragraph that is all text, the
   * link's text, or '' at the caret. Null when the highlight spans paragraphs or cells or holds a
   * picture; the address then goes on all of its text as it is.
   */
  text: string | null
  /** The highlighted text, shown read-only when it is not offered as Text to show. */
  fixedText?: string
}

/** The text between two positions when it lies within one paragraph and holds nothing but text. */
function plainText(doc: PMNode, { from, to }: LinkRange): string | null {
  const $from = doc.resolve(from)
  if (!$from.sameParent(doc.resolve(to)) || !$from.parent.isTextblock) return null
  let onlyText = true
  doc.nodesBetween(from, to, (node) => {
    if (node.isInline && !node.isText) onlyText = false
    return onlyText
  })
  return onlyText ? doc.textBetween(from, to) : null
}

const shortText = (s: string): string => (s.length > 200 ? `${s.slice(0, 199)}…` : s)

function hasText(doc: PMNode, { from, to }: LinkRange): boolean {
  let found = false
  doc.nodesBetween(from, to, (node) => {
    if (node.isText) found = true
    return !found
  })
  return found
}

/** The link holding this whole range; for the caret, a link on both sides of it (not one it only touches). */
function linkAround(state: EditorState, from: number, to: number): LinkInfo | null {
  const type = state.schema.marks['link']
  if (!type) return null
  const $from = state.doc.resolve(from)
  const after = $from.nodeAfter?.marks.find((m) => m.type === type)
  if (!after) return null
  if (from === to && !$from.nodeBefore?.marks.some((m) => m.eq(after))) return null
  const range = getMarkRange($from, type, after.attrs)
  return range && range.from <= from && to <= range.to ? { ...range, href: hrefOf(after) } : null
}

/** Edit this link: its text and its address. */
export function editLinkTarget(editor: Editor, link: LinkInfo): LinkTarget {
  const doc = editor.state.doc
  const text = plainText(doc, link)
  return { editor, doc, ranges: [{ from: link.from, to: link.to }], link, text, ...(text === null ? { fixedText: shortText(doc.textBetween(link.from, link.to, ' ', ' ')) } : {}) }
}

/**
 * The word at this position, not counting text that is already a link or anything that is not text
 * (a picture, a line break): the word Add link takes when nothing is highlighted.
 */
function wordAt(doc: PMNode, pos: number): LinkRange | null {
  const $pos = doc.resolve(pos)
  const block = $pos.parent
  if (!block.isTextblock) return null
  const type = doc.type.schema.marks['link']
  // One character per position in the paragraph, so offsets in the text are positions in it.
  let text = ''
  block.forEach((child) => {
    text += child.isText && !child.marks.some((m) => m.type === type) ? child.text! : '￼'.repeat(child.nodeSize)
  })
  const word = wordBounds(text, pos - $pos.start())
  return word ? { from: $pos.start() + word.start, to: $pos.start() + word.end } : null
}

/** Whether a point on screen is on the text between two positions (the glyphs drawn, not the space beside them). */
function pointOnText(view: EditorView, { from, to }: LinkRange, x: number, y: number): boolean {
  try {
    const start = view.domAtPos(from)
    const end = view.domAtPos(to)
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    return Array.from(range.getClientRects()).some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)
  } catch {
    return false
  }
}

/**
 * Add a link to the text in these ranges, or at the caret when they hold no text. With nothing
 * highlighted, a caret inside a word, or a right-click on one (`point`), takes that whole word as
 * Word does, so the address never goes in the middle of a word.
 */
export function addLinkTarget(editor: Editor, ranges: LinkRange[], point?: { x: number; y: number }): LinkTarget {
  const doc = editor.state.doc
  // In the order of the text (highlighted cells list the cell the highlight ended in first).
  const withText = ranges.filter((r) => r.from < r.to && hasText(doc, r)).sort((a, b) => a.from - b.from)
  if (!withText.length) {
    // Nothing highlighted (or only a picture): the link's text goes in at the caret, or after the picture.
    const end = ranges.length ? Math.max(...ranges.map((r) => r.to)) : editor.state.selection.to
    const $end = doc.resolve(Math.min(end, doc.content.size))
    const at = $end.parent.inlineContent ? $end.pos : Selection.near($end, -1).from
    // The word at the caret: the caret inside it (not just at one end, where a new link may follow
    // the word), or the right-click on its letters.
    const word = !ranges.some((r) => r.from < r.to) ? wordAt(doc, at) : null
    if (word && (point ? pointOnText(editor.view, word, point.x, point.y) : word.from < at && at < word.to)) {
      return { editor, doc, ranges: [word], text: doc.textBetween(word.from, word.to) }
    }
    return { editor, doc, ranges: [{ from: at, to: at }], text: '' }
  }
  const text = withText.length === 1 ? plainText(doc, withText[0]!) : null
  return { editor, doc, ranges: withText, text, ...(text === null ? { fixedText: shortText(withText.map((r) => doc.textBetween(r.from, r.to, ' ', ' ')).join(' ').trim()) } : {}) }
}

/**
 * Insert > Link… or Ctrl+K: edit the link the caret (or the highlight) is inside, as Office does, or
 * else add one to the highlighted text or at the caret.
 */
export function linkTargetFromSelection(editor: Editor): LinkTarget {
  const ranges = highlightedRanges(editor)
  const only = ranges.length === 1 ? ranges[0]! : null
  const link = only && editor.state.selection instanceof TextSelection ? linkAround(editor.state, only.from, only.to) : null
  return link ? editLinkTarget(editor, link) : addLinkTarget(editor, ranges)
}

/** Whether the text the dialog acts on is still where it was when the dialog opened. */
function stillThere(now: PMNode, target: LinkTarget): boolean {
  const then = target.doc
  if (now === then || now.eq(then)) return true
  const same = (pos: number): boolean => {
    const a = now.resolve(pos)
    const b = then.resolve(pos)
    return a.start() === b.start() && a.parent.eq(b.parent)
  }
  return target.ranges.every(({ from, to }) => to <= now.content.size && same(from) && same(to) && now.slice(from, to).eq(then.slice(from, to)))
}

/** Replace a range of text with new text, in the look of its first character, as a link. */
function replaceWithLink(tr: Transaction, from: number, to: number, words: string, link: Mark): number {
  const type = link.type
  const look = (tr.doc.resolve(from).nodeAfter?.marks ?? []).filter((m) => m.type !== type)
  tr.replaceWith(from, to, tr.doc.type.schema.text(words, link.addToSet(look)))
  return from + words.length
}

/**
 * OK in the link dialog: add the link, or change the one being edited, as one undo step (a single
 * Ctrl+Z straight after takes it off and brings back any text it replaced). `text` is the Text to
 * show (null when not offered); left empty, the address as typed is the text. `href` is the address
 * the link holds (see normaliseAddress). Nothing changes if the text has moved meanwhile. Returns
 * whether the page changed.
 */
export function applyLink(target: LinkTarget, text: string | null, href: string, typed: string): boolean {
  const { editor } = target
  if (editor.isDestroyed) return false
  const { state, view } = editor
  const type = state.schema.marks['link']
  if (!type || !stillThere(state.doc, target)) {
    view.focus()
    return false
  }
  const first = target.ranges[0]!
  // A new link gets the mark's own defaults with this address: exactly the attributes of a pasted
  // link or one saved by 1.2.5. An edited link keeps its other attributes and changes its address.
  const $first = state.doc.resolve(first.from)
  const old = target.link ? $first.parent.childAfter($first.parentOffset).node?.marks.find((m) => m.type === type) : undefined
  const link = type.create({ ...(old?.attrs ?? {}), href })
  const tr = state.tr
  const words = text || typed
  const changedText = target.text !== null && text !== null && text !== target.text
  if (first.from === first.to) {
    // At the caret: the words go in as a link, in the look of the text there. The link mark does not
    // reach past its end, so what is typed next is plain text.
    const look = (state.storedMarks ?? state.doc.resolve(first.from).marks()).filter((m) => m.type !== type)
    tr.insert(first.from, state.schema.text(words, link.addToSet(look)))
    tr.setSelection(TextSelection.create(tr.doc, first.from + words.length))
  } else if (changedText) {
    const end = replaceWithLink(tr, first.from, first.to, words, link)
    tr.setSelection(TextSelection.create(tr.doc, end))
  } else if (target.link) {
    // The whole link takes the new address, a picture inside it too; the same address changes nothing.
    if (target.link.href !== href) tr.addMark(first.from, first.to, link)
  } else {
    // The same text: only the link is added or changed, and the text keeps all its formatting.
    const doc = tr.doc
    for (const { from, to } of target.ranges) {
      doc.nodesBetween(from, to, (node, pos, parent) => {
        if (node.isText && parent?.type.allowsMarkType(type)) tr.addMark(Math.max(pos, from), Math.min(pos + node.nodeSize, to), link)
        return true
      })
    }
  }
  if (tr.docChanged) dispatchOwnStep(view, tr.scrollIntoView())
  // Back into the text at once, so typing or Ctrl+Z goes on in this box (see removeLinks).
  view.focus()
  return tr.docChanged
}
