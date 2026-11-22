/**
 * Shared data model for PageBinder. Every file the app writes is one of these
 * shapes serialised as JSON. See PROGRAM_DESCRIPTION.md section 8.
 */

export const FORMAT_VERSION = 1

export type PaperSize = 'letter' | 'tabloid' | 'legal' | 'a4' | 'a3' | 'custom'
export type Orientation = 'portrait' | 'landscape'

export interface Margins {
  top: number
  right: number
  bottom: number
  left: number
}

export interface PaperSettings {
  size: PaperSize
  orientation: Orientation
  /** Only used when size is 'custom'. Inches. */
  widthIn?: number
  heightIn?: number
  /** Inches. */
  margins: Margins
}

export const DEFAULT_PAPER: PaperSettings = {
  size: 'letter',
  orientation: 'portrait',
  margins: { top: 1, right: 1, bottom: 1, left: 1 }
}

/**
 * The paper a notebook made with Create notebook starts with: narrow margins, 0.5 inch all round.
 * Only new notebooks use it; DEFAULT_PAPER stays the fallback everywhere else, so existing
 * notebooks and pages never change.
 */
export const NEW_NOTEBOOK_PAPER: PaperSettings = {
  size: 'letter',
  orientation: 'portrait',
  margins: { top: 0.5, right: 0.5, bottom: 0.5, left: 0.5 }
}

export const PAPER_DIMENSIONS_IN: Record<Exclude<PaperSize, 'custom'>, [number, number]> = {
  letter: [8.5, 11],
  tabloid: [11, 17],
  legal: [8.5, 14],
  a4: [8.27, 11.69],
  a3: [11.69, 16.54]
}

export interface NotebookMeta {
  format: number
  id: string
  name: string
  created: string
  modified: string
  /**
   * Folder names of top-level sections and groups, in the order they were created. Since 1.2.5 the
   * tabs show them alphabetically (inactive ones last); the list is still kept, so 1.2.4 shows them as before.
   */
  order: string[]
  settings: {
    paper: PaperSettings
    history?: { enabled: boolean; keepAllHours: number; dailyDays: number; weeklyWeeks: number | null }
    recycleDays?: number
  }
}

export interface GroupMeta {
  format: number
  id: string
  name: string
  created: string
  /** Folder names of child sections and groups, in the order they were created (see NotebookMeta.order). */
  order: string[]
  /** Marked inactive: shown grey, after the active tabs. Optional: older groups lack it. */
  inactive?: boolean
}

export interface SectionMeta {
  format: number
  id: string
  name: string
  color: string
  created: string
  /** Page folder names in display order (inactive pages are shown after the others). */
  pageOrder: string[]
  defaultTemplate?: string
  /** Marked inactive: shown grey, after the active tabs. Optional: older sections lack it. */
  inactive?: boolean
  /**
   * IDs of the pages in this section marked inactive: shown grey, at the end of the page list. Kept
   * here rather than in page.json so marking a page changes neither its history nor its last-edited
   * date. Optional: older sections lack it.
   */
  inactivePages?: string[]
}

export interface FileEntry {
  /** File name inside images/ or attachments/ after the app's naming rules. */
  name: string
  /** Name the file arrived with, shown to the user. */
  originalName: string
  size: number
  sha256: string
  added: string
}

/** ProseMirror / TipTap JSON document. Kept loose on purpose. */
export type EditorJSON = { type: string; [key: string]: unknown }

export interface TextContainer {
  kind: 'text'
  id: string
  /** Canvas pixels, origin top-left of the canvas. */
  x: number
  y: number
  width: number
  content: EditorJSON
  /** Pictures anchored in the text box, with the text flowing beside them. Optional: older pages have none. */
  pictures?: AnchoredPicture[]
}

/**
 * A picture anchored inside a text box at a spot the user chose. It keeps its size when the box is
 * resized and moves with the box. Text flows down the side with more room and continues below it.
 */
export interface AnchoredPicture {
  id: string
  /** File name inside the page's images folder (also listed in the manifest). */
  name: string
  originalName: string
  /** Pixels from the top-left of the text box's text area. */
  x: number
  y: number
  width: number
  height: number
}

export interface ImageObject {
  kind: 'image'
  id: string
  x: number
  y: number
  width: number
  height: number
  /** File name inside the page's images folder. */
  name: string
  originalName: string
  /** Rendered in place (default) or shown as an attachment card. */
  display?: 'inline' | 'card'
  /**
   * Set when the picture is one page of a printout made from an attached PDF. The text is
   * the PDF page's own text layer, captured when the printout was made, so the page can be
   * found by search. Attachments that are not printed out never contribute their text.
   */
  printout?: PrintoutInfo
}

export interface PrintoutInfo {
  /** Name of the attachment the printout was made from, as the user sees it. */
  source: string
  /** Page number within that attachment, from 1. */
  page: number
  /** Text of that page, empty for a scanned page with no text layer. */
  text: string
}

/** Metadata read from an attached email at insert time. */
export interface MailMeta {
  subject: string
  from: string
  date: string
}

export interface FileObject {
  kind: 'file'
  id: string
  x: number
  y: number
  width: number
  /** File name inside the page's attachments folder. */
  name: string
  originalName: string
  mail?: MailMeta
}

export type DrawTool = 'line' | 'arrow' | 'rect' | 'ellipse'

/** A drawn shape. For lines and arrows, `a` and `b` are the end points; x, y, width, height is the bounding box. */
export interface ShapeObject {
  kind: 'shape'
  id: string
  shape: DrawTool
  x: number
  y: number
  width: number
  height: number
  a?: { x: number; y: number }
  b?: { x: number; y: number }
  stroke: string
  strokeWidth: number
  /** null means no fill: what is behind the shape shows through. */
  fill: string | null
}

export type CanvasObject = TextContainer | ImageObject | FileObject | ShapeObject

/** What to print in the margin bands. */
export interface PrintSettings {
  footerSheetNumbers: boolean
}

export const DEFAULT_PRINT: PrintSettings = { footerSheetNumbers: true }

export interface PageDoc {
  format: number
  id: string
  title: string
  created: string
  modified: string
  tags: string[]
  parentPageId?: string
  /** The account name of whoever saved the page last (optional; pages from 1.1.1 and earlier lack it). */
  modifiedBy?: string
  /** The paper border on screen (View > Toggle Page Border). Missing means on. With it off, the
   *  editor lets text run on with no gaps at sheet boundaries; printing is unchanged. */
  pageBorder?: boolean
  /** The alignment grid on screen (View > Toggle Grid). Missing means off. */
  pageGrid?: boolean
  /** On a page made from a template: the text box whose first line is the page's name, kept in step
   *  as the text changes (see `src/shared/pageTitle.ts`). Renaming the page removes it. Optional: other
   *  pages, and pages from 1.2.0 and earlier, lack it. */
  titleSource?: string
  paper: PaperSettings
  print?: PrintSettings
  objects: CanvasObject[]
  manifest: {
    images: FileEntry[]
    attachments: FileEntry[]
  }
  /** SHA-256 of the canonical JSON of every field above. */
  checksum: string
}

/* ---------- Tree as shown in the UI ---------- */

export interface PageRef {
  id: string
  title: string
  /** Path of the page folder relative to the notebook root. */
  relPath: string
  modified: string
  parentPageId?: string
  /** Marked inactive (SectionMeta.inactivePages). */
  inactive?: boolean
}

export interface SectionNode {
  kind: 'section'
  id: string
  name: string
  color: string
  relPath: string
  pages: PageRef[]
  defaultTemplate?: string
  inactive?: boolean
}

export interface GroupNode {
  kind: 'group'
  id: string
  name: string
  relPath: string
  children: TreeChild[]
  inactive?: boolean
}

export type TreeChild = SectionNode | GroupNode

export interface NotebookTree {
  root: string
  meta: NotebookMeta
  children: TreeChild[]
  /** Metadata files that were missing and regenerated with defaults. */
  regenerated: string[]
  /** Set when the notebook opened is the Templates notebook (never stored). */
  templates?: boolean
}

/* ---------- Results of loading and saving ---------- */

export interface RecoveryNotice {
  kind: 'recovered-from-history' | 'no-valid-version' | 'draft-available' | 'missing-files'
  message: string
  /** Snapshot file name when recovered from history. */
  snapshot?: string
}

export interface LoadPageResult {
  relPath: string
  doc: PageDoc
  notices: RecoveryNotice[]
  /** Names (under images/ or attachments/) that are missing or the wrong size. */
  missing: string[]
  /** Present when an autosave draft newer than the saved page exists. */
  draft?: PageDoc
}

export interface SavePageResult {
  /** May differ from the input when the title changed and the folder was renamed. */
  relPath: string
  doc: PageDoc
  /** Snapshot written to .history before this save, if any. */
  snapshot?: string
}

export interface HistoryEntry {
  name: string
  modified: string
  size: number
}

/* ---------- View settings ---------- */

/**
 * The View menu's checkboxes. They belong to this computer, not to a notebook: they are kept in the
 * settings folder (view-settings.json, see main/viewSettings.ts) and never written into a notebook.
 */
export interface ViewSettings {
  /** The page sits at the left of the canvas, as it did before 1.2.6, instead of in the middle. */
  alignPageLeft: boolean
  /** The page list shows the section groups and sections of the whole notebook. */
  groupsInPageList: boolean
}

export const DEFAULT_VIEW_SETTINGS: ViewSettings = { alignPageLeft: false, groupsInPageList: false }

export const SECTION_COLORS = [
  '#1D9E75', '#D85A30', '#D4537E', '#EF9F27', '#7F77DD', '#378ADD', '#639922', '#888780'
]
