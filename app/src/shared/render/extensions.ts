/**
 * The one list of editor extensions. The app's editors and the page.html
 * renderer both use it, so what is editable is exactly what is rendered.
 */
import { StarterKit } from '@tiptap/starter-kit'
import { Heading } from '@tiptap/extension-heading'
import { TableKit, TableCell, TableHeader } from '@tiptap/extension-table'
import { TaskList, TaskItem } from '@tiptap/extension-list'
import { TextStyleKit } from '@tiptap/extension-text-style'
import { TextAlign } from '@tiptap/extension-text-align'
import { DocTableRow, RowResize } from './rowResize'
import { TableSizing } from './tableSizing'
import { TableBorders, bordersToStyle, type Borders } from './tableBorders'
import { TabKey } from './tabKey'
import { TableContentPaste } from './tableContentPaste'
import { ParagraphSpacing } from './lineHeight'
import { TextImage } from './textImage'

/** Cells carry a fill colour and vertical alignment, set from the table toolbar. */
const cellAttributes = {
  backgroundColor: {
    default: null,
    parseHTML: (el: HTMLElement) => el.style.backgroundColor || el.getAttribute('data-bg') || null,
    renderHTML: (attrs: Record<string, unknown>) => (attrs['backgroundColor'] ? { style: `background-color: ${attrs['backgroundColor']}`, 'data-bg': attrs['backgroundColor'] } : {})
  },
  borders: {
    default: null,
    parseHTML: (el: HTMLElement) => {
      const raw = el.getAttribute('data-borders')
      if (!raw) return null
      try {
        return JSON.parse(raw) as Borders
      } catch {
        return null
      }
    },
    renderHTML: (attrs: Record<string, unknown>) => {
      const b = attrs['borders'] as Borders | null
      if (!b || !Object.keys(b).length) return {}
      return { style: bordersToStyle(b), 'data-borders': JSON.stringify(b) }
    }
  }
}

export const DocTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellAttributes }
  }
})
export const DocTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellAttributes }
  }
})

export const FONT_FAMILIES = [
  { label: 'System', value: '' },
  { label: 'Helvetica', value: 'Helvetica, Arial, sans-serif' },
  { label: 'Arial', value: 'Arial, sans-serif' },
  { label: 'Times New Roman', value: '"Times New Roman", Times, serif' },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Courier New', value: '"Courier New", Courier, monospace' },
  { label: 'Verdana', value: 'Verdana, sans-serif' },
  { label: 'Calibri', value: 'Calibri, "Segoe UI", sans-serif' },
  { label: 'Wingdings 2', value: '"Wingdings 2"' }
]

export const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72]

/** `imageBase`: where pictures inside text are loaded from (the page's images folder). */
export function documentExtensions(opts: { imageBase?: string } = {}) {
  return [
    // Web addresses that are typed or pasted stay plain text (the user's request). autolink off stops
    // links made as you type; linkOnPaste off stops one made when an address is pasted over
    // highlighted text; shouldAutoLink stops the paste rule that links addresses in any pasted text,
    // which runs whatever the other two say. With autolink off the mark is not inclusive either, so
    // text typed at the end of a link stays plain. The mark itself is unchanged, so links already in
    // pages show, save, and print as before, and real links in pasted HTML still arrive as links.
    StarterKit.configure({ link: { openOnClick: false, autolink: false, linkOnPaste: false, shouldAutoLink: () => false }, heading: false }),
    // Headings are no longer offered, but pages written with them still show and print them: the
    // node stays, without the typing shortcuts ("# " and Mod-Alt-1 to 6) that would make new ones.
    Heading.extend({ addInputRules: () => [], addKeyboardShortcuts: () => ({}) }),
    TableKit.configure({ table: { resizable: true, cellMinWidth: 40 }, tableCell: false, tableHeader: false, tableRow: false }),
    DocTableCell,
    DocTableHeader,
    DocTableRow,
    RowResize,
    TableSizing,
    TableBorders,
    TabKey,
    TableContentPaste,
    TaskList,
    TaskItem.configure({ nested: true }),
    TextStyleKit.configure({ lineHeight: false }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    ParagraphSpacing,
    TextImage.configure({ imageBase: opts.imageBase ?? 'images/' })
  ]
}
