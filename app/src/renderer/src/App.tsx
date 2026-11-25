import type { JSX } from 'react'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { NotebookTree, PageDoc, RecoveryNotice, PageRef, FileEntry, PaperSettings, PrintSettings, MailMeta, DrawTool, CanvasObject } from '@shared/types'
import { renderPdfPages } from './pdfPrintout'
import { paperPixels } from './paper'
import { ActiveEditorProvider, useActiveEditor } from './editorContext'
import type { Editor } from '@tiptap/react'
import { childrenOf, findNode, findSection, groupPath, firstSection, parentGroupRel, retitlePage } from './tree'
import { isUnderRel, moveNavigation, pagesBySection, remapRelPrefix, sectionOfPage, withMovedContents } from '@shared/treePaths'
import { withTitleFromText } from '@shared/pageTitle'
import { Welcome } from './components/Welcome'
import { NotebookPropertiesDialog } from './components/NotebookPropertiesDialog'
import { Toolbar } from './components/Toolbar'
import { Breadcrumb } from './components/Breadcrumb'
import { SectionTabs } from './components/SectionTabs'
import { PageList } from './components/PageList'
import { PageTree, type PageTreeActions } from './components/PageTree'
import { remapOpenState } from './pageTreeStore'
import { Canvas } from './components/Canvas'
import { Dialog, type DialogSpec } from './components/Dialog'
import { PageSetupDialog } from './components/PageSetupDialog'
import { PrintPreview } from './components/PrintPreview'
import { SearchBox } from './components/SearchBox'
import { HistoryPanel } from './components/HistoryPanel'
import { RecyclePanel } from './components/RecyclePanel'
import { VerifyPanel } from './components/VerifyPanel'
import { ExportDialog, type ExportScope } from './components/ExportDialog'
import { AboutDialog } from './components/AboutDialog'
import { MoveCopyDialog } from './components/MoveCopyDialog'
import { TemplateDialog } from './components/TemplateDialog'
import type { TemplateInfo } from '../../preload/api'
import type { TreeChild } from '@shared/types'
import type { DocName } from '../../preload/api'
import type { SearchHit } from '../../preload/api'
import { isImageFile, clampZoom, type CanvasCommands, type ChangeOpts } from './components/Canvas'
import { textImageNames, renameTextImages } from '@shared/render/textImage'
import type { AnchoredPicture } from '@shared/types'
import { textAreaWidth, TEXT_BOX_INSET } from '@shared/render/anchoredPictures'
import { applyLink, linkTargetFromSelection, type LinkTarget } from './links'
import { normaliseAddress } from '@shared/linkAddress'
import { pageToOpen, remapLastPages } from '@shared/lastPages'

interface PageState {
  relPath: string
  doc: PageDoc
  notices: RecoveryNotice[]
  missing: string[]
  draft?: PageDoc
  dirty: boolean
  version: number
}

type SaveStatus = 'saved' | 'unsaved' | 'saving'

const DRAFT_DELAY_MS = 1500
const IDLE_SAVE_MS = 20000


/**
 * The text box whose text has the cursor (outside a table), and where the cursor sits in its text
 * area in canvas pixels: pictures inserted, pasted, or chosen from the menu go there.
 */
function textBoxAtCursor(): { id: string; at: { x: number; y: number } } | null {
  const active = document.activeElement as HTMLElement | null
  const text = active?.closest?.('.text-container .tiptap') as HTMLElement | null
  const box = text?.closest('.text-container[data-object-id]') as HTMLElement | null
  const sel = window.getSelection()
  if (!text || !box || !sel || !sel.rangeCount) return null
  const range = sel.getRangeAt(0)
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
  if (start?.closest('td, th')) return null
  let r = range.getBoundingClientRect()
  if (!r.height && start) r = start.getBoundingClientRect()
  const area = text.getBoundingClientRect()
  const zoom = Number((text.closest('.canvas') as HTMLElement | null)?.dataset['zoom']) || 1
  return { id: box.dataset['objectId']!, at: { x: Math.max(0, (r.left - area.left) / zoom), y: Math.max(0, (r.top - area.top) / zoom) } }
}

export function App(): JSX.Element {
  const [tree, setTree] = useState<NotebookTree | null>(null)
  const [groupRel, setGroupRel] = useState('')
  const [sectionRel, setSectionRel] = useState<string | null>(null)
  const [page, setPage] = useState<PageState | null>(null)
  /** The breadcrumb level and open section as last drawn, for work that outlives a render. */
  const navRef = useRef({ groupRel, sectionRel })
  navRef.current = { groupRel, sectionRel }
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved')
  const [pageSetupOpen, setPageSetupOpen] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [panel, setPanel] = useState<'history' | 'recycle' | 'verify' | 'export' | 'properties' | null>(null)
  const [drawTool, setDrawTool] = useState<DrawTool | null>(null)
  const [selectionInfo, setSelectionInfo] = useState({ shapes: 0, total: 0 })
  /** App clipboard for page objects; files are copied between page folders (and notebooks) on paste. */
  const objectClipboard = useRef<{ objects: CanvasObject[]; fromRel: string; fromRoot: string } | null>(null)
  /** What copying objects put on the system clipboard, to recognise it at paste time. */
  const clipMarker = useRef<string | null>(null)
  const [canPaste, setCanPaste] = useState(false)
  /** The object clipboard holds a picture that can go into a text box. */
  const [canPastePicture, setCanPastePicture] = useState(false)
  /** Pages copied or cut. Copied pages paste into any notebook; cut pages move within their own. */
  const [copiedPages, setCopiedPages] = useState<{ pages: PageRef[]; root: string; cut: boolean } | null>(null)
  /** Pages were copied or cut after any objects: Ctrl/Cmd+V on a row of the page list with groups pastes them. */
  const pagesCopiedLast = useRef(false)
  const holdPages = (pages: PageRef[], root: string, cut: boolean): void => {
    pagesCopiedLast.current = true
    setCopiedPages({ pages, root, cut })
  }
  const onSelectionInfo = useCallback((i: { shapes: number; total: number }) => setSelectionInfo((cur) => (cur.shapes === i.shapes && cur.total === i.total ? cur : i)), [])
  const [about, setAbout] = useState<DocName | 'about' | 'dependencies' | null>(null)
  /** The pages of the Templates notebook, offered by Add page and as section defaults. */
  const [templates, setTemplates] = useState<TemplateInfo[]>([])
  const [moveCopy, setMoveCopy] = useState<{ mode: 'page'; page: PageRef } | { mode: 'container'; node: TreeChild } | null>(null)
  const [templateFor, setTemplateFor] = useState<PageRef | null>(null)
  /** The open notebook is the Templates notebook. */
  const [templateMode, setTemplateMode] = useState(false)
  const templateModeRef = useRef(false)
  templateModeRef.current = templateMode
  const treeRef = useRef<NotebookTree | null>(null)
  treeRef.current = tree
  const reloadTree = useCallback((): Promise<NotebookTree> => window.pagebinder.notebook.reload(), [])
  const [search, setSearch] = useState<{ terms: string[]; active: number } | null>(null)
  const [matchCount, setMatchCount] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<DialogSpec | null>(null)
  const dialogRef = useRef(dialog)
  dialogRef.current = dialog
  const [renamingRel, setRenamingRel] = useState<string | null>(null)

  const pageRef = useRef<PageState | null>(null)
  pageRef.current = page
  /**
   * Bumped to draw the canvas afresh: whenever a page opens that is not the one shown (see openPage),
   * when a draft is restored, and when the program itself changed
   * text boxes' text (text boxes read their text only when first drawn).
   */
  const [canvasEpoch, setCanvasEpoch] = useState(0)
  /**
   * The page last opened in each section of the open notebook (page ID by section path): opening a
   * section goes back to it. Kept for the session per notebook (by root), and filled when a notebook
   * opens from what this computer remembers (`lastPagesReady`), which the main process keeps by
   * permanent IDs for notebooks in the Recent list only. The Templates notebook, which is not in that
   * list, is remembered for the session only.
   */
  const lastPagesByRoot = useRef(new Map<string, Map<string, string>>())
  const lastPages = useRef(new Map<string, string>())
  const lastPagesReady = useRef<Promise<void>>(Promise.resolve())
  /** A page was opened: remember it for its section, here and (without waiting) on this computer. */
  const rememberOpened = useCallback((pageRel: string, docId: string): void => {
    const sec = sectionOfPage(pageRel)
    // The ID the page list knows the page by, which is the page's own except for a damaged page.
    const id = (treeRef.current && findSection(treeRef.current, sec)?.pages.find((p) => p.relPath === pageRel)?.id) || docId
    if (lastPages.current.get(sec) === id) return
    lastPages.current.delete(sec)
    lastPages.current.set(sec, id)
    void window.pagebinder.notebook.rememberSectionPage(pageRel, id)
  }, [])
  const draftTimer = useRef<number | undefined>(undefined)
  const saveTimer = useRef<number | undefined>(undefined)
  const saving = useRef<Promise<void> | null>(null)
  const insertTableRef = useRef<() => boolean>(() => false)
  const canvasCommands = useRef<CanvasCommands>({ deleteSelected: () => {}, styleShapes: () => {}, insertTextBox: () => {}, insertTable: () => {}, selectIds: () => {} })
  const activeEditorRef = useRef<Editor | null>(null)
  // Undo history for everything outside a text box: object operations on a page
  // (a snapshot of that page) and notebook operations (create, delete, move, copy a page).
  // `remap` moves the paths an entry keeps for itself (sections pages came from or went to) when a
  // section or group holding them is renamed or moved; `pageRel` is moved for every entry.
  type NotebookEntry = { kind: 'notebook'; label: string; pageRel: string; undo: (self: NotebookEntry) => Promise<void>; redo: (self: NotebookEntry) => Promise<void>; remap?: (fix: (rel: string) => string) => void }
  type HistoryEntry = { kind: 'objects'; pageRel: string; doc: PageDoc } | NotebookEntry
  const undoStack = useRef<HistoryEntry[]>([])
  const redoStack = useRef<HistoryEntry[]>([])
  const lastHistoryKey = useRef<string | null>(null)
  const pushHistory = (entry: HistoryEntry): void => {
    undoStack.current.push(entry)
    if (undoStack.current.length > 200) undoStack.current.shift()
    redoStack.current = []
    lastHistoryKey.current = null
  }
  /** A page's folder may be renamed on save; keep history pointing at it. */
  const remapHistory = (from: string, to: string): void => {
    if (from === to) return
    for (const stack of [undoStack.current, redoStack.current]) for (const e of stack) if (e.pageRel === from) e.pageRel = to
  }
  /**
   * A page's folder moved (a new name renames it when the page is saved, and a page named after its
   * first line of text gets new names as it is edited): undo, the naming box, and the page clipboard
   * follow it.
   */
  const followMovedPage = (from: string, to: string): void => {
    if (from === to) return
    remapHistory(from, to)
    setRenamingRel((r) => (r === from ? to : r))
    if (freshPageRel.current === from) freshPageRel.current = to
    setCopiedPages((c) => (c && c.root === treeRef.current?.root && c.pages.some((p) => p.relPath === from) ? { ...c, pages: c.pages.map((p) => (p.relPath === from ? { ...p, relPath: to } : p)) } : c))
  }
  /**
   * A section or group was renamed or moved from `from` to `to`, and every path inside it with it:
   * undo, the naming box, and the page and object clipboards follow (the main process follows
   * pages that moved by themselves, not pages whose section or group moved).
   */
  const followMovedContainer = (from: string, to: string): void => {
    if (!from || from === to) return
    const fix = (rel: string): string => remapRelPrefix(rel, from, to)
    for (const stack of [undoStack.current, redoStack.current]) {
      for (const e of stack) {
        e.pageRel = fix(e.pageRel)
        if (e.kind === 'notebook') e.remap?.(fix)
      }
    }
    setRenamingRel((r) => (r ? fix(r) : r))
    if (freshPageRel.current) freshPageRel.current = fix(freshPageRel.current)
    const root = treeRef.current?.root
    setCopiedPages((c) => (c && c.root === root && c.pages.some((p) => isUnderRel(p.relPath, from)) ? { ...c, pages: c.pages.map((p) => ({ ...p, relPath: fix(p.relPath) })) } : c))
    const clip = objectClipboard.current
    if (clip && clip.fromRoot === root) clip.fromRel = fix(clip.fromRel)
    // The page list with groups keeps which rows are open by path.
    if (treeRef.current) remapOpenState(treeRef.current.meta.id, from, to)
    // So does the page last opened in each section (in place: a notebook's map is filled once it arrives).
    const remembered = remapLastPages(lastPages.current, from, to)
    lastPages.current.clear()
    for (const [rel, id] of remembered) lastPages.current.set(rel, id)
  }

  // Errors from the main process arrive as "Error invoking remote method 'x': Error: message".
  const fail = (err: unknown): void => setError((err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''))

  const refreshTemplates = useCallback(async (): Promise<void> => {
    try {
      setTemplates(await window.pagebinder.template.list())
    } catch {
      setTemplates([])
    }
  }, [])


  /* ---------- saving ---------- */

  const clearTimers = (): void => {
    window.clearTimeout(draftTimer.current)
    window.clearTimeout(saveTimer.current)
  }

  const savePage = useCallback(async (): Promise<void> => {
    if (saving.current) await saving.current
    const p = pageRef.current
    if (!p || !p.dirty) return
    clearTimers()
    setSaveStatus('saving')
    const run = (async () => {
      try {
        const result = await window.pagebinder.page.save(p.relPath, p.doc)
        followMovedPage(p.relPath, result.relPath)
        setPage((cur) => {
          if (!cur || cur.relPath !== p.relPath) return cur
          const stillDirty = cur.version !== p.version
          return {
            ...cur,
            relPath: result.relPath,
            doc: stillDirty ? { ...cur.doc, id: result.doc.id, created: result.doc.created } : result.doc,
            draft: undefined,
            notices: cur.notices.filter((n) => n.kind !== 'draft-available'),
            dirty: stillDirty
          }
        })
        const stillDirty = pageRef.current?.version !== p.version
        setSaveStatus(stillDirty ? 'unsaved' : 'saved')
        setTree(await reloadTree())
      } catch (err) {
        setSaveStatus('unsaved')
        fail(err)
      }
    })()
    saving.current = run
    await run
    saving.current = null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadTree])

  const onPageChange = useCallback(
    (next: PageDoc, opts: ChangeOpts = { history: 'none' }) => {
      const cur = pageRef.current
      if (cur) {
        const key = opts.history === 'coalesce' ? (opts.key ?? null) : null
        if (opts.history === 'push' || (opts.history === 'coalesce' && key !== lastHistoryKey.current)) {
          undoStack.current.push({ kind: 'objects', pageRel: cur.relPath, doc: cur.doc })
          if (undoStack.current.length > 200) undoStack.current.shift()
          redoStack.current = []
        }
        lastHistoryKey.current = key
      }
      // A page named after its first line of text takes the line's new wording, in the page list at once.
      const named = withTitleFromText(next)
      if (cur && named.titleSource && named.title !== cur.doc.title) {
        const rel = cur.relPath
        setTree((t) => (t ? retitlePage(t, rel, named.title) : t))
      }
      // The canvas changes objects only and may hold a file list a moment old (a picture inserted into
      // a text box adds its file while the text changes), so the page keeps its own current file list.
      setPage((c) => (c ? { ...c, doc: { ...named, manifest: c.doc.manifest }, dirty: true, version: c.version + 1 } : c))
      setSaveStatus('unsaved')
      window.clearTimeout(draftTimer.current)
      draftTimer.current = window.setTimeout(() => {
        const p = pageRef.current
        if (p && p.dirty) window.pagebinder.page.saveDraft(p.relPath, p.doc).catch(fail)
      }, DRAFT_DELAY_MS)
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => void savePage(), IDLE_SAVE_MS)
    },
    [savePage]
  )

  /** Apply a history snapshot, keeping the current text of containers that still exist. */
  const applySnapshot = useCallback((snapshot: PageDoc): void => {
    const cur = pageRef.current
    if (!cur) return
    const current = new Map(cur.doc.objects.map((o) => [o.id, o]))
    const objects = snapshot.objects.map((o) => {
      const now = current.get(o.id)
      return o.kind === 'text' && now && now.kind === 'text' ? { ...o, content: now.content } : o
    })
    lastHistoryKey.current = null
    // Undo and redo change objects, never the name: a page renamed by hand keeps its name, and one
    // named after its first line of text takes the restored line.
    const { titleSource: _then, ...rest } = snapshot
    const doc = withTitleFromText({ ...rest, objects, manifest: cur.doc.manifest, id: cur.doc.id, created: cur.doc.created, title: cur.doc.title, ...(cur.doc.titleSource ? { titleSource: cur.doc.titleSource } : {}) })
    if (doc.title !== cur.doc.title) {
      const rel = cur.relPath
      setTree((t) => (t ? retitlePage(t, rel, doc.title) : t))
    }
    setPage((p) => (p ? { ...p, doc, dirty: true, version: p.version + 1 } : p))
    setSaveStatus('unsaved')
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => void savePage(), 2000)
  }, [savePage])

  const inTextEditor = (): boolean => !!(document.activeElement as HTMLElement | null)?.closest('.tiptap')

  /** Inside a text box, the editor's own history is used while it has something to undo or redo. */
  const editorCan = (what: 'undo' | 'redo'): boolean => {
    const ed = activeEditorRef.current
    return !!ed && inTextEditor() && (what === 'undo' ? ed.can().undo() : ed.can().redo())
  }

  const historyBusy = useRef(false)
  const step = useCallback(
    async (direction: 'undo' | 'redo'): Promise<void> => {
      if (historyBusy.current) return
      const from = direction === 'undo' ? undoStack.current : redoStack.current
      const to = direction === 'undo' ? redoStack.current : undoStack.current
      const entry = from.pop()
      if (!entry) return
      historyBusy.current = true
      try {
        ;(document.activeElement as HTMLElement | null)?.blur()
        if (entry.kind === 'objects') {
          const shown = pageRef.current
          const tabs = { ...navRef.current }
          if (shown?.relPath !== entry.pageRel && shown?.doc.id !== entry.doc.id) {
            await savePage()
            // The tabs and breadcrumb go with the page, as for any page opened in another section.
            await goToPage(entry.pageRel)
          }
          const cur = pageRef.current
          // The page opened is the entry's when it has the entry's path, or its ID (the page was found
          // where it moved). Otherwise it could not be opened, for example because its section was
          // deleted: nothing is applied to the page shown instead, the tabs go back to where they
          // were, and the change is dropped, so it does not stand in front of every undo after it.
          if (!cur || (cur.relPath !== entry.pageRel && cur.doc.id !== entry.doc.id)) {
            setGroupRel(tabs.groupRel)
            setSectionRel(tabs.sectionRel)
            setError(`${direction === 'undo' ? 'Undo' : 'Redo'} skipped a change: the page it was on is no longer in this notebook.`)
            return
          }
          to.push({ kind: 'objects', pageRel: cur.relPath, doc: cur.doc })
          applySnapshot(entry.doc)
        } else {
          await savePage()
          if (direction === 'undo') await entry.undo(entry)
          else await entry.redo(entry)
          to.push(entry)
        }
      } catch (err) {
        fail(err)
      } finally {
        historyBusy.current = false
        lastHistoryKey.current = null
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [applySnapshot, savePage]
  )

  const undo = useCallback((): void => {
    if (editorCan('undo')) {
      activeEditorRef.current!.commands.undo()
      return
    }
    void step('undo')
  }, [step])

  const redo = useCallback((): void => {
    if (editorCan('redo')) {
      activeEditorRef.current!.commands.redo()
      return
    }
    void step('redo')
  }, [step])

  useEffect(() => {
    if (!drawTool) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setDrawTool(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawTool])

  // Cmd/Ctrl+Z: the editor handles it while it has history of its own; otherwise the page history does.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return
      if (editorCan(e.shiftKey ? 'redo' : 'undo')) return
      e.preventDefault()
      e.stopPropagation()
      if (e.shiftKey) redo()
      else undo()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [undo, redo])

  /* ---------- navigation ---------- */

  /**
   * Counts every page opened, section opened, and notebook opened or closed. A section that waits a
   * moment before opening its page (see selectSection) opens nothing if anything else was opened
   * meanwhile.
   */
  const navigations = useRef(0)

  const openPage = useCallback(
    async (rel: string | null): Promise<void> => {
      navigations.current += 1
      await savePage()
      clearTimers()
      if (!rel) {
        setPage(null)
        pageRef.current = null
        setSaveStatus('saved')
        return
      }
      try {
        const loaded = await window.pagebinder.page.load(rel)
        lastHistoryKey.current = null
        const shown = pageRef.current
        const next = { ...loaded, dirty: false, version: 0 }
        setPage(next)
        // Whoever awaits this reads the page opened straight away, not at the next drawing (undo of a
        // change on another page applies it to the page it reads here).
        pageRef.current = next
        // Text boxes read their text only when first drawn, and React keeps a box on screen while
        // the next page has one with the same ID: a copied page keeps its original's box IDs, and a
        // version restored from Page History keeps the page's own. So the page opened is drawn afresh
        // from what was loaded, or the last page's text would stay on screen and be saved over this
        // one. Only the page already shown, reopened in the same folder with the same content (it was
        // just saved), keeps its drawing, and with it the place scrolled to and each box's undo.
        const same = !!shown && shown.relPath === loaded.relPath && shown.doc.id === loaded.doc.id && JSON.stringify(shown.doc.objects) === JSON.stringify(loaded.doc.objects)
        if (!same) setCanvasEpoch((n) => n + 1)
        setSaveStatus('saved')
        // Every page shown, by any route, is the one its section opens on next time.
        rememberOpened(loaded.relPath, loaded.doc.id)
        if (loaded.notices.some((n) => n.kind === 'recovered-from-history' || n.kind === 'no-valid-version')) {
          setTree(await reloadTree())
        }
      } catch (err) {
        fail(err)
      }
    },
    [savePage, reloadTree, rememberOpened]
  )

  /**
   * Open a page wherever it is in the notebook: the tabs and breadcrumb move to its section first, as
   * a search hit does. Unlike opening its section, this opens that page, not the section's first.
   */
  const goToPage = useCallback(
    async (rel: string): Promise<void> => {
      const sec = sectionOfPage(rel)
      setGroupRel(parentGroupRel(sec))
      setSectionRel(sec)
      await openPage(rel)
    },
    [openPage]
  )

  /** Open a section on the page last opened in it, while that page is still there; else its first page. */
  const selectSection = useCallback(
    async (t: NotebookTree, rel: string | null): Promise<void> => {
      const opening = (navigations.current += 1)
      setSearch(null)
      setSectionRel(rel)
      const section = findSection(t, rel)
      // Straight after a notebook opens, what this computer remembers may still be on its way (it is
      // waited for a moment at most: a slow disk never holds up opening the section). A section
      // already opened in this session needs none of it. A page, section, or notebook opened during
      // the wait stays: this section then opens nothing.
      if (section && section.pages.length > 1 && !(rel && lastPages.current.has(rel))) {
        await Promise.race([lastPagesReady.current, new Promise<void>((r) => window.setTimeout(r, 1500))])
        if (navigations.current !== opening) return
      }
      await openPage(pageToOpen(section?.pages, rel ? lastPages.current.get(rel) : undefined))
    },
    [openPage]
  )

  const navigateGroup = useCallback(
    async (t: NotebookTree, rel: string): Promise<void> => {
      setGroupRel(rel)
      await selectSection(t, firstSection(childrenOf(t, rel))?.relPath ?? null)
    },
    [selectSection]
  )

  const loadNotebook = useCallback(
    async (t: NotebookTree): Promise<void> => {
      // The last notebook's page and place go with it. Drawn with this notebook's tree, its paths
      // would name sections and pages here (the page list with groups would open them).
      navigations.current += 1
      clearTimers()
      setPage(null)
      setSectionRel(null)
      setGroupRel('')
      setTree(t)
      setTemplateMode(!!t.templates)
      templateModeRef.current = !!t.templates
      setError(null)
      undoStack.current = []
      redoStack.current = []
      if (t.regenerated.length) {
        setError(`Some notebook metadata was missing and has been rebuilt with defaults: ${t.regenerated.join(', ')}`)
      }
      // The page last opened in each section: this session's for this notebook, then what this
      // computer remembers for the sections not opened in this session yet. Nothing waits for it
      // but opening a section.
      let mine = lastPagesByRoot.current.get(t.root)
      if (!mine) {
        mine = new Map()
        lastPagesByRoot.current.set(t.root, mine)
      }
      const fill = mine
      lastPages.current = fill
      lastPagesReady.current = window.pagebinder.notebook.lastPages().then(
        (stored) => {
          for (const [rel, id] of Object.entries(stored)) if (!fill.has(rel)) fill.set(rel, id)
        },
        () => undefined
      )
      // Back to the page last opened in this notebook, when it still exists; else the first page.
      const last = await window.pagebinder.notebook.lastPage().catch(() => null)
      const lastSection = last ? last.slice(0, last.lastIndexOf('/')) : null
      if (last && lastSection && findSection(t, lastSection)?.pages.some((p) => p.relPath === last)) {
        setSearch(null)
        setGroupRel(parentGroupRel(lastSection))
        setSectionRel(lastSection)
        await openPage(last)
      } else {
        await navigateGroup(t, '')
      }
      await refreshTemplates()
    },
    [navigateGroup, refreshTemplates, openPage]
  )

  /* ---------- notebook actions ---------- */

  const createNotebook = useCallback(async (): Promise<void> => {
    const parent = await window.pagebinder.notebook.pickParent()
    if (!parent) return
    setDialog({
      kind: 'name',
      title: 'New notebook',
      label: 'Notebook name',
      submitLabel: 'Create',
      onSubmit: (name) => {
        void (async () => {
          try {
            await savePage()
            await loadNotebook(await window.pagebinder.notebook.create(parent, name))
          } catch (err) {
            fail(err)
          }
        })()
      }
    })
  }, [loadNotebook, savePage])

  const openNotebookFolder = useCallback(async (): Promise<void> => {
    const root = await window.pagebinder.notebook.pickFolder()
    if (!root) return
    try {
      await savePage()
      await loadNotebook(await window.pagebinder.notebook.open(root))
    } catch (err) {
      fail(err)
    }
  }, [loadNotebook, savePage])

  const openRecent = useCallback(
    async (root: string): Promise<void> => {
      try {
        await savePage()
        await loadNotebook(await window.pagebinder.notebook.open(root))
      } catch (err) {
        fail(err)
      }
    },
    [loadNotebook, savePage]
  )

  /** The Templates notebook opens like any other notebook. */
  const openTemplatesNotebook = useCallback(async (): Promise<void> => {
    try {
      await savePage()
      await loadNotebook(await window.pagebinder.notebook.openTemplates())
    } catch (err) {
      fail(err)
    }
  }, [loadNotebook, savePage])

  const switchNotebook = useCallback(async (): Promise<void> => {
    navigations.current += 1
    await savePage()
    setTemplateMode(false)
    templateModeRef.current = false
    await window.pagebinder.notebook.close()
    setTree(null)
    setPage(null)
    setSectionRel(null)
    setGroupRel('')
  }, [savePage])

  /* ---------- section and page actions ---------- */

  /** After a page is created, deleted, moved, or copied, show the right place. */
  const showPage = useCallback(
    async (t: NotebookTree, rel: string | null, sectionOf?: string): Promise<void> => {
      setTree(t)
      const sec = rel ? rel.slice(0, rel.lastIndexOf('/')) : (sectionOf ?? null)
      if (sec !== null) {
        setGroupRel(parentGroupRel(sec))
        setSectionRel(sec)
      }
      if (rel) await openPage(rel)
      else if (sec !== null) await selectSection(t, sec)
    },
    [openPage, selectSection]
  )

  /** Undoable creation of several pages at once (a paste): one undo recycles them all. */
  const recordCreateMany = (rels: string[], label: string): void => {
    if (!rels.length) return
    if (rels.length === 1) {
      recordCreate(rels[0]!, label)
      return
    }
    let current = [...rels]
    let recycled: { name: string; section: string }[] = []
    pushHistory({
      kind: 'notebook',
      label,
      pageRel: rels[0]!,
      undo: async () => {
        recycled = []
        let last: NotebookTree | null = null
        for (const rel of current) {
          if (pageRef.current?.relPath === rel) {
            clearTimers()
            setPage(null)
          }
          const r = await window.pagebinder.page.delete(rel)
          recycled.push({ name: r.name, section: rel.slice(0, rel.lastIndexOf('/')) })
          last = r.tree
        }
        if (last) await showPage(last, null, current[0]!.slice(0, current[0]!.lastIndexOf('/')))
      },
      redo: async () => {
        const back: string[] = []
        let last: NotebookTree | null = null
        for (const r of recycled) {
          const res = await window.pagebinder.recycle.restore(r.name, r.section)
          back.push(res.rel)
          last = res.tree
        }
        current = back
        if (last) await showPage(last, back[back.length - 1] ?? null)
      },
      remap: (fix) => {
        current = current.map(fix)
        recycled = recycled.map((r) => ({ ...r, section: fix(r.section) }))
      }
    })
  }

  /** Undoable creation: undo recycles the page, redo restores it. */
  const recordCreate = (relPath: string, label: string): void => {
    let recycled = ''
    pushHistory({
      kind: 'notebook',
      label,
      pageRel: relPath,
      undo: async (self) => {
        if (pageRef.current?.relPath === self.pageRel) {
          clearTimers()
          setPage(null)
        }
        const r = await window.pagebinder.page.delete(self.pageRel)
        recycled = r.name
        await showPage(r.tree, null, self.pageRel.slice(0, self.pageRel.lastIndexOf('/')))
      },
      redo: async (self) => {
        const r = await window.pagebinder.recycle.restore(recycled, self.pageRel.slice(0, self.pageRel.lastIndexOf('/')))
        self.pageRel = r.rel
        await showPage(r.tree, r.rel)
      }
    })
  }

  const addSection = (): void =>
    setDialog({
      kind: 'name',
      title: 'New section',
      label: 'Section name',
      submitLabel: 'Create',
      onSubmit: (name) => {
        void (async () => {
          try {
            const { rel, tree: t } = await window.pagebinder.section.create(groupRel, name)
            setTree(t)
            await selectSection(t, rel)
          } catch (err) {
            fail(err)
          }
        })()
      }
    })

  const addGroup = (): void =>
    setDialog({
      kind: 'name',
      title: 'New section group',
      label: 'Group name',
      submitLabel: 'Create',
      onSubmit: (name) => {
        void (async () => {
          try {
            const { rel, tree: t } = await window.pagebinder.section.createGroup(groupRel, name)
            setTree(t)
            await navigateGroup(t, rel)
          } catch (err) {
            fail(err)
          }
        })()
      }
    })

  /**
   * A section or group (`before`, as the tree listed it) is now at `to`, renamed or moved, and the
   * main process replied with `returned`. Show it with its contents, and when it holds the open
   * section, the breadcrumb level, or the open page, follow it there: the page stays open, reloaded
   * from its new folder (any change made meanwhile is saved there first). Returns the tree shown.
   */
  const followContainer = async (before: TreeChild, to: string, returned: NotebookTree): Promise<NotebookTree> => {
    const from = before.relPath
    const shown = withMovedContents(returned, before, to)
    setTree(shown)
    if (from === to) return shown
    followMovedContainer(from, to)
    const p = pageRef.current
    const was = { ...navRef.current, pageRel: p?.relPath ?? null }
    const now = moveNavigation(was, from, to)
    if (now.groupRel !== was.groupRel) setGroupRel(now.groupRel)
    if (now.sectionRel !== was.sectionRel) setSectionRel(now.sectionRel)
    if (p && now.pageRel && now.pageRel !== p.relPath) {
      const moved = { ...p, relPath: now.pageRel }
      pageRef.current = moved
      setPage((cur) => (cur && cur.relPath === p.relPath ? { ...cur, relPath: moved.relPath } : cur))
      await openPage(now.pageRel)
    }
    return shown
  }

  const renameNode = (rel: string): void => {
    if (!tree) return
    const node = findNode(tree.children, rel)
    if (!node) return
    setDialog({
      kind: 'name',
      title: node.kind === 'section' ? 'Rename section' : 'Rename section group',
      label: 'Name',
      initial: node.name,
      submitLabel: 'Rename',
      onSubmit: (name) => {
        void (async () => {
          try {
            await savePage()
            clearTimers()
            // The node as listed now, with everything in it, to show until the main process has it all.
            const before = (treeRef.current && findNode(treeRef.current.children, rel)) || node
            const { rel: newRel, tree: t } = await window.pagebinder.section.rename(rel, name)
            await followContainer(before, newRel, t)
          } catch (err) {
            fail(err)
          }
        })()
      }
    })
  }

  const setColor = async (rel: string, color: string): Promise<void> => {
    try {
      setTree(await window.pagebinder.section.setColor(rel, color))
    } catch (err) {
      fail(err)
    }
  }

  /** Mark a section or group inactive (grey, after the active tabs) or active again. */
  const setContainerInactive = async (node: TreeChild, inactive: boolean): Promise<void> => {
    try {
      setTree(await window.pagebinder.section.setInactive(node.relPath, inactive))
    } catch (err) {
      fail(err)
    }
  }

  /**
   * Mark pages inactive (grey, at the end of their section's list) or active again. Each section
   * keeps the marks for its own pages, so the pages are sent section by section.
   */
  const setPagesInactive = async (pages: PageRef[], inactive: boolean): Promise<void> => {
    try {
      let t: NotebookTree | null = null
      for (const [sec, list] of pagesBySection(pages)) t = await window.pagebinder.page.setInactive(sec, list.map((p) => p.id), inactive)
      if (t) setTree(t)
    } catch (err) {
      fail(err)
    }
  }

  /** The open page's border and grid: saved with the page (border on and grid off when not set). */
  const showBorder = page?.doc.pageBorder !== false
  const showGrid = page?.doc.pageGrid === true
  const togglePageView = (key: 'pageBorder' | 'pageGrid'): void => {
    const p = pageRef.current
    if (!p) return
    const on = key === 'pageBorder' ? p.doc.pageBorder !== false : p.doc.pageGrid === true
    onPageChange({ ...p.doc, [key]: !on }, { history: 'push' })
  }

  /** The page just created and not yet named (its first name also goes into its title block). */
  const freshPageRel = useRef<string | null>(null)
  /** A new page in `target` (the open section when not given), opened for naming. */
  const addPage = useCallback(async (target?: string): Promise<void> => {
    const sec = target ?? sectionRel
    if (!sec) return
    try {
      await savePage()
      const { relPath, tree: t, followsText } = await window.pagebinder.page.create(sec, templateModeRef.current ? 'New template' : undefined, templateModeRef.current ? {} : { titleBlock: true })
      setTree(t)
      await goToPage(relPath)
      // A page from the section's default template is named after its first line of text: no naming step.
      if (!followsText) {
        freshPageRel.current = relPath
        setRenamingRel(relPath)
      }
      recordCreate(relPath, 'new page')
    } catch (err) {
      fail(err)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goToPage, savePage, sectionRel])

  const renamePage = async (rel: string, title: string): Promise<void> => {
    setRenamingRel(null)
    // The name typed straight after creating a page is its first name: the title block takes it.
    const firstName = freshPageRel.current === rel
    freshPageRel.current = null
    try {
      await savePage()
      const result = await window.pagebinder.page.rename(rel, title, { firstName })
      // `rel` may be a moment out of date: saving the page just now may have moved its folder (a page
      // named after its first line of text). `result.from` is the folder that was renamed.
      followMovedPage(result.from, result.relPath)
      followMovedPage(rel, result.relPath)
      setTree(result.tree)
      const open = (r: string | undefined): boolean => r === rel || r === result.from
      if (open(pageRef.current?.relPath)) {
        setPage((cur) => (cur && open(cur.relPath) ? { ...cur, relPath: result.relPath, doc: result.doc, dirty: false, version: 0 } : cur))
        setSaveStatus('saved')
        // Text boxes read their text once; the title block's new name needs a fresh draw.
        if (firstName) setCanvasEpoch((n) => n + 1)
      }
    } catch (err) {
      fail(err)
    }
  }

  const deletePage = (target: PageRef): void =>
    setDialog({
      kind: 'confirm',
      title: templateMode ? 'Delete template' : 'Delete page',
      message: `Move "${target.title || 'Untitled page'}" to the notebook's recycle folder?${templateMode ? ' Pages already made from it are not affected.' : ''}`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            if (pageRef.current?.relPath === target.relPath) {
              clearTimers()
              setPage(null)
            }
            let section = target.relPath.slice(0, target.relPath.lastIndexOf('/'))
            const r = await window.pagebinder.page.delete(target.relPath)
            setTree(r.tree)
            if (pageRef.current === null) await selectSection(r.tree, sectionRel)
            let recycled = r.name
            pushHistory({
              kind: 'notebook',
              label: 'delete page',
              pageRel: target.relPath,
              undo: async (self) => {
                const back = await window.pagebinder.recycle.restore(recycled, section)
                self.pageRel = back.rel
                await showPage(back.tree, back.rel)
              },
              redo: async (self) => {
                if (pageRef.current?.relPath === self.pageRel) {
                  clearTimers()
                  setPage(null)
                }
                const again = await window.pagebinder.page.delete(self.pageRel)
                recycled = again.name
                await showPage(again.tree, null, section)
              },
              remap: (fix) => {
                section = fix(section)
              }
            })
          } catch (err) {
            fail(err)
          }
        })()
      }
    })

  const restoreDraft = (): void => {
    setPage((cur) => (cur && cur.draft ? { ...cur, doc: cur.draft, draft: undefined, dirty: true, version: cur.version + 1, notices: cur.notices.filter((n) => n.kind !== 'draft-available') } : cur))
    // The draft's text boxes have the page's IDs: draw them afresh so the draft's text shows.
    setCanvasEpoch((n) => n + 1)
    window.setTimeout(() => void savePage(), 0)
  }
  const discardDraft = (): void => {
    const p = pageRef.current
    if (!p) return
    window.pagebinder.page.discardDraft(p.relPath).catch(fail)
    setPage((cur) => (cur ? { ...cur, draft: undefined, notices: cur.notices.filter((n) => n.kind !== 'draft-available') } : cur))
  }

  /* ---------- copy and paste ---------- */

  const copyObjects = useCallback((objects: CanvasObject[]): void => {
    const p = pageRef.current
    if (!p || !objects.length) return
    objectClipboard.current = { objects: JSON.parse(JSON.stringify(objects)) as CanvasObject[], fromRel: p.relPath, fromRoot: treeRef.current?.root ?? '' }
    pagesCopiedLast.current = false
    setCanPaste(true)
    setCanPastePicture(objects.some((o) => o.kind === 'image' && o.display !== 'card'))
    // The system clipboard gets a marker, so a paste in a text box can tell whether these objects
    // are still the latest thing copied (text copied since then pastes as text).
    const first = objects[0]!
    const label = objects.length === 1 && (first.kind === 'image' || first.kind === 'file') ? first.originalName : `${objects.length} objects`
    clipMarker.current = `${label}\u2060`
    void navigator.clipboard.writeText(clipMarker.current).catch(() => undefined)
  }, [])

  /** Copy (or cut) a picture anchored in a text box, as a picture object for the page. */
  const copyAnchoredPicture = useCallback(
    (boxId: string, pictureId: string, cut: boolean): void => {
      const p = pageRef.current
      const box = p?.doc.objects.find((o) => o.id === boxId)
      const pic = box?.kind === 'text' ? (box.pictures ?? []).find((q) => q.id === pictureId) : undefined
      if (!p || !box || !pic) return
      copyObjects([{ kind: 'image', id: newId(), x: box.x + TEXT_BOX_INSET + pic.x, y: box.y + TEXT_BOX_INSET + pic.y, width: pic.width, height: pic.height, name: pic.name, originalName: pic.originalName }])
      if (!cut) return
      pushHistory({ kind: 'objects', pageRel: p.relPath, doc: p.doc })
      setPage((cur) => {
        if (!cur) return cur
        const objects = cur.doc.objects.map((o) => (o.id === boxId && o.kind === 'text' ? { ...o, pictures: (o.pictures ?? []).filter((q) => q.id !== pictureId) } : o))
        return { ...cur, doc: { ...cur.doc, objects }, dirty: true, version: cur.version + 1 }
      })
      setSaveStatus('unsaved')
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => void savePage(), 500)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [copyObjects, savePage]
  )


  const pasteObjects = useCallback(
    async (at?: { x: number; y: number }): Promise<void> => {
      const clip = objectClipboard.current
      const p = pageRef.current
      if (!clip || !p) return
      try {
        // Files that live in another page's folder (perhaps in another notebook) are copied into this one first.
        const otherNotebook = clip.fromRoot !== treeRef.current?.root
        const needed: { sub: 'images' | 'attachments'; name: string; originalName?: string }[] = []
        if (otherNotebook || clip.fromRel !== p.relPath) {
          for (const o of clip.objects) {
            if (o.kind === 'image') needed.push({ sub: 'images', name: o.name, originalName: o.originalName })
            else if (o.kind === 'text') {
              for (const name of textImageNames(o.content)) needed.push({ sub: 'images', name })
              for (const pic of o.pictures ?? []) needed.push({ sub: 'images', name: pic.name, originalName: pic.originalName })
            }
            else if (o.kind === 'file') needed.push({ sub: 'attachments', name: o.name, originalName: o.originalName })
          }
        }
        const copied = needed.length ? await window.pagebinder.page.copyFilesBetween(clip.fromRel, p.relPath, needed, otherNotebook ? clip.fromRoot : undefined) : []
        const rename = new Map(copied.map((c) => [`${c.sub}/${c.from}`, c.entry]))
        const minX = Math.min(...clip.objects.map((o) => o.x))
        const minY = Math.min(...clip.objects.map((o) => o.y))
        const dx = at ? at.x - minX : 24
        const dy = at ? at.y - minY : 24
        const ids: string[] = []
        const fresh: CanvasObject[] = clip.objects.map((o) => {
          const id = newId()
          ids.push(id)
          const moved = { ...o, id, x: o.x + dx, y: o.y + dy } as CanvasObject
          if (moved.kind === 'shape' && moved.a && moved.b) {
            moved.a = { x: moved.a.x + dx, y: moved.a.y + dy }
            moved.b = { x: moved.b.x + dx, y: moved.b.y + dy }
          }
          if (moved.kind === 'image') {
            const e = rename.get(`images/${moved.name}`)
            if (e) moved.name = e.name
          }
          if (moved.kind === 'file') {
            const e = rename.get(`attachments/${moved.name}`)
            if (e) moved.name = e.name
          }
          if (moved.kind === 'text') {
            moved.content = renameTextImages(moved.content, (name) => rename.get(`images/${name}`)?.name)
            if (moved.pictures) moved.pictures = moved.pictures.map((pic) => ({ ...pic, id: newId(), name: rename.get(`images/${pic.name}`)?.name ?? pic.name }))
          }
          return moved
        })
        pushHistory({ kind: 'objects', pageRel: p.relPath, doc: p.doc })
        setPage((cur) => {
          if (!cur) return cur
          const manifest = {
            images: [...cur.doc.manifest.images, ...copied.filter((c) => c.sub === 'images').map((c) => c.entry)],
            attachments: [...cur.doc.manifest.attachments, ...copied.filter((c) => c.sub === 'attachments').map((c) => c.entry)]
          }
          return { ...cur, doc: { ...cur.doc, objects: [...cur.doc.objects, ...fresh], manifest }, dirty: true, version: cur.version + 1 }
        })
        setSaveStatus('unsaved')
        window.clearTimeout(saveTimer.current)
        saveTimer.current = window.setTimeout(() => void savePage(), 1000)
        canvasCommands.current.selectIds(ids)
      } catch (err) {
        fail(err)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [savePage]
  )

  /** Paste the copied or cut pages into `target` (the open section when not given). */
  const pastePage = useCallback(async (target?: string): Promise<void> => {
    const clip = copiedPages
    const dest = target ?? sectionRel
    if (!clip || !dest) return
    const here = clip.root === treeRef.current?.root
    if (clip.cut) {
      if (here) await pasteCutPages(clip.pages, dest)
      return
    }
    try {
      await savePage()
      const made: string[] = []
      let t: NotebookTree | null = null
      for (const p of clip.pages) {
        const r = await window.pagebinder.move.copyPage(p.relPath, dest, here ? undefined : clip.root)
        made.push(r.rel)
        t = r.tree
      }
      if (t) setTree(t)
      if (made.length) await goToPage(made[made.length - 1]!)
      recordCreateMany(made, made.length === 1 ? 'paste page' : `paste ${made.length} pages`)
    } catch (err) {
      fail(err)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [copiedPages, sectionRel, savePage, goToPage])

  /**
   * Paste pages that were cut: they move into `target` (pages already there stay put), keeping their
   * saved versions. The clipboard empties, as in File Explorer, and one undo moves them all back.
   */
  const pasteCutPages = async (cutPages: PageRef[], target: string): Promise<void> => {
    try {
      await savePage()
      let moved: { rel: string; from: string }[] = []
      let t: NotebookTree | null = null
      for (const p of cutPages) {
        const from = p.relPath.slice(0, p.relPath.lastIndexOf('/'))
        if (from === target) continue
        if (pageRef.current?.relPath === p.relPath) {
          clearTimers()
          setPage(null)
        }
        const r = await window.pagebinder.move.page(p.relPath, target)
        moved.push({ rel: r.rel, from })
        t = r.tree
      }
      setCopiedPages(null)
      if (t) setTree(t)
      if (!moved.length) return
      await goToPage(moved[moved.length - 1]!.rel)
      let dest = target
      const moveAll = async (to: (m: { rel: string; from: string }) => string): Promise<void> => {
        const next: { rel: string; from: string }[] = []
        let tree2: NotebookTree | null = null
        for (const m of moved) {
          if (pageRef.current?.relPath === m.rel) {
            clearTimers()
            setPage(null)
          }
          const r = await window.pagebinder.move.page(m.rel, to(m))
          next.push({ rel: r.rel, from: m.from })
          tree2 = r.tree
        }
        moved = next
        if (tree2) await showPage(tree2, next[next.length - 1]?.rel ?? null)
      }
      pushHistory({
        kind: 'notebook',
        label: moved.length === 1 ? 'move page' : `move ${moved.length} pages`,
        pageRel: moved[0]!.rel,
        undo: () => moveAll((m) => m.from),
        redo: () => moveAll(() => dest),
        remap: (fix) => {
          moved = moved.map((m) => ({ rel: fix(m.rel), from: fix(m.from) }))
          dest = fix(dest)
        }
      })
    } catch (err) {
      fail(err)
    }
  }

  /** Delete several pages (or templates) after one confirmation; one undo restores them all. */
  const deletePages = (targets: PageRef[]): void => {
    if (targets.length === 1) {
      deletePage(targets[0]!)
      return
    }
    const n = targets.length
    setDialog({
      kind: 'confirm',
      title: templateMode ? `Delete ${n} templates` : `Delete ${n} pages`,
      message: `Move these ${n} ${templateMode ? 'templates' : 'pages'} to the notebook's recycle folder?${templateMode ? ' Pages already made from them are not affected.' : ''}`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            let recycled: { name: string; section: string }[] = []
            let last: NotebookTree | null = null
            for (const target of targets) {
              if (pageRef.current?.relPath === target.relPath) {
                clearTimers()
                setPage(null)
              }
              const r = await window.pagebinder.page.delete(target.relPath)
              recycled.push({ name: r.name, section: target.relPath.slice(0, target.relPath.lastIndexOf('/')) })
              last = r.tree
            }
            if (last) setTree(last)
            if (pageRef.current === null && last) await selectSection(last, sectionRel)
            let current: string[] = []
            pushHistory({
              kind: 'notebook',
              label: `delete ${n} pages`,
              pageRel: targets[0]!.relPath,
              undo: async () => {
                current = []
                let t: NotebookTree | null = null
                for (const r of recycled) {
                  const back = await window.pagebinder.recycle.restore(r.name, r.section)
                  current.push(back.rel)
                  t = back.tree
                }
                if (t) await showPage(t, current[0] ?? null)
              },
              redo: async () => {
                recycled = []
                let t: NotebookTree | null = null
                for (const rel of current) {
                  if (pageRef.current?.relPath === rel) {
                    clearTimers()
                    setPage(null)
                  }
                  const again = await window.pagebinder.page.delete(rel)
                  recycled.push({ name: again.name, section: rel.slice(0, rel.lastIndexOf('/')) })
                  t = again.tree
                }
                if (t) await showPage(t, null, current[0]!.slice(0, current[0]!.lastIndexOf('/')))
              },
              remap: (fix) => {
                current = current.map(fix)
                recycled = recycled.map((r) => ({ ...r, section: fix(r.section) }))
              }
            })
          } catch (err) {
            fail(err)
          }
        })()
      }
    })
  }

  /** Full name from the OS account, then the date and time, inserted at the cursor in the current font. */
  const insertSignature = useCallback(async (editor: import('@tiptap/react').Editor): Promise<void> => {
    try {
      const name = await window.pagebinder.about.userName()
      const when = new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
      editor.chain().focus().insertContent(`${name} ${when}`).run()
    } catch (err) {
      fail(err)
    }
  }, [])

  /** Render a PDF attachment's pages as pictures stacked below its card, each sized to the printable width. */
  const insertPrintout = useCallback(
    async (obj: CanvasObject): Promise<void> => {
      const p = pageRef.current
      if (!p || obj.kind !== 'file') return
      try {
        setError(null)
        const data = await window.pagebinder.page.readAttachment(p.relPath, 'attachments', obj.name)
        const pages = await renderPdfPages(data)
        if (!pages.length) return
        const paper = paperPixels(p.doc.paper)
        const width = paper.width - paper.margins.left - paper.margins.right
        const entries: FileEntry[] = []
        for (let i = 0; i < pages.length; i++) {
          entries.push(await window.pagebinder.page.addImage(p.relPath, `${obj.originalName.replace(/\.pdf$/i, '')} page ${i + 1}.png`, pages[i]!.bytes))
        }
        pushHistory({ kind: 'objects', pageRel: p.relPath, doc: p.doc })
        let y = obj.y + 72
        const objects: CanvasObject[] = pages.map((pg, i) => {
          const height = Math.round((width * pg.height) / pg.width)
          const made: CanvasObject = {
            kind: 'image',
            id: newId(),
            x: paper.margins.left,
            y,
            width,
            height,
            name: entries[i]!.name,
            originalName: entries[i]!.originalName,
            printout: { source: obj.originalName, page: i + 1, text: pg.text }
          }
          y += height + 16
          return made
        })
        setPage((cur) => (cur ? { ...cur, doc: { ...cur.doc, objects: [...cur.doc.objects, ...objects], manifest: { ...cur.doc.manifest, images: [...cur.doc.manifest.images, ...entries] } }, dirty: true, version: cur.version + 1 } : cur))
        setSaveStatus('unsaved')
        window.clearTimeout(saveTimer.current)
        saveTimer.current = window.setTimeout(() => void savePage(), 1000)
      } catch (err) {
        fail(err)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [savePage]
  )

  /* ---------- templates, move and copy ---------- */

  /** A new page from a template in `target` (the open section when not given). */
  const addPageFromTemplate = async (ref: string, target?: string): Promise<void> => {
    const sec = target ?? sectionRel
    if (!sec) return
    try {
      await savePage()
      const { relPath, tree: t, followsText } = await window.pagebinder.template.createPage(sec, ref)
      setTree(t)
      await goToPage(relPath)
      // Named after its first line of text, the page needs no naming step; a template with no text does.
      if (!followsText) setRenamingRel(relPath)
      recordCreate(relPath, 'new page from template')
    } catch (err) {
      fail(err)
    }
  }

  const saveTemplate = async (page: PageRef, templateSectionRel: string, name: string): Promise<void> => {
    try {
      await savePage()
      setTemplates(await window.pagebinder.template.save(page.relPath, templateSectionRel, name))
    } catch (err) {
      fail(err)
      throw err
    }
  }

  const movePageTo = async (pageRel: string, targetSectionRel: string, copy: boolean): Promise<void> => {
    try {
      await savePage()
      if (pageRef.current?.relPath === pageRel && !copy) {
        clearTimers()
        setPage(null)
      }
      let fromSection = pageRel.slice(0, pageRel.lastIndexOf('/'))
      let toSection = targetSectionRel
      const { rel, tree: t } = copy ? await window.pagebinder.move.copyPage(pageRel, targetSectionRel) : await window.pagebinder.move.page(pageRel, targetSectionRel)
      setTree(t)
      await goToPage(rel)
      if (copy) recordCreate(rel, 'copy page')
      else {
        pushHistory({
          kind: 'notebook',
          label: 'move page',
          pageRel: rel,
          undo: async (self) => {
            if (pageRef.current?.relPath === self.pageRel) {
              clearTimers()
              setPage(null)
            }
            const back = await window.pagebinder.move.page(self.pageRel, fromSection)
            self.pageRel = back.rel
            await showPage(back.tree, back.rel)
          },
          redo: async (self) => {
            if (pageRef.current?.relPath === self.pageRel) {
              clearTimers()
              setPage(null)
            }
            const again = await window.pagebinder.move.page(self.pageRel, toSection)
            self.pageRel = again.rel
            await showPage(again.tree, again.rel)
          },
          remap: (fix) => {
            fromSection = fix(fromSection)
            toSection = fix(toSection)
          }
        })
      }
    } catch (err) {
      fail(err)
    }
  }

  /**
   * Move or copy a section or group into a group, or into the notebook itself. A move that takes the
   * open page with it keeps that page open in its new place. Otherwise the window shows the moved or
   * copied section or group, on its first page.
   */
  const moveContainerTo = async (node: TreeChild, targetContainerRel: string, copy: boolean): Promise<void> => {
    try {
      await savePage()
      clearTimers()
      // The node as listed now, with everything in it, to show until the main process has it all.
      const before = (treeRef.current && findNode(treeRef.current.children, node.relPath)) || node
      const show = async (t: NotebookTree, rel: string): Promise<void> => {
        if (node.kind === 'section') {
          setGroupRel(parentGroupRel(rel))
          await selectSection(t, rel)
        } else await navigateGroup(t, rel)
      }
      if (copy) {
        const { rel, tree: t } = await window.pagebinder.move.copyContainer(node.relPath, targetContainerRel)
        // The copy's pages have new IDs, which only the background folder check reads: until it
        // reports, the copy is listed with its sections and groups but no pages, and the page to open
        // is found from the original, whose folders the copy repeats.
        setTree(withMovedContents(t, before, rel, { pages: false }))
        await show(withMovedContents(t, before, rel), rel)
        return
      }
      const holdsOpen = [navRef.current.groupRel, navRef.current.sectionRel, pageRef.current?.relPath].some((r) => !!r && isUnderRel(r, node.relPath))
      const { rel, tree: t } = await window.pagebinder.move.container(node.relPath, targetContainerRel)
      const shown = await followContainer(before, rel, t)
      if (!holdsOpen) await show(shown, rel)
    } catch (err) {
      fail(err)
    }
  }

  const deleteContainer = (node: TreeChild): void =>
    setDialog({
      kind: 'confirm',
      title: node.kind === 'section' ? 'Delete section' : 'Delete section group',
      message: `Move "${node.name}" and everything in it to the notebook's recycle folder? It can be restored from File > Recycled Pages.`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            await savePage()
            clearTimers()
            setPage(null)
            const t = await window.pagebinder.move.deleteContainer(node.relPath)
            setTree(t)
            await navigateGroup(t, groupRel && findNodeRel(t, groupRel) ? groupRel : '')
          } catch (err) {
            fail(err)
          }
        })()
      }
    })

  const findNodeRel = (t: NotebookTree, rel: string): boolean => childrenOf(t, parentGroupRel(rel)).some((c) => c.relPath === rel)

  /* ---------- history, recycle, verify ---------- */

  const openHistory = useCallback(async (): Promise<void> => {
    if (!pageRef.current) return
    await savePage()
    setPanel('history')
  }, [savePage])

  const restoreVersion = async (name: string): Promise<void> => {
    const p = pageRef.current
    if (!p) return
    try {
      const result = await window.pagebinder.page.restoreSnapshot(p.relPath, name)
      setTree(result.tree)
      setPanel(null)
      undoStack.current = []
      redoStack.current = []
      await openPage(result.relPath)
    } catch (err) {
      fail(err)
    }
  }

  const copyVersion = async (name: string): Promise<void> => {
    const p = pageRef.current
    if (!p) return
    try {
      const result = await window.pagebinder.page.copySnapshot(p.relPath, name)
      setTree(result.tree)
      setPanel(null)
      await openPage(result.relPath)
    } catch (err) {
      fail(err)
    }
  }

  const restoreRecycled = async (name: string): Promise<void> => {
    const t = tree
    if (!t) return
    // Only a page whose section is gone needs somewhere to go; the main process says so if there is none.
    const fallback = sectionRel ?? firstSection(childrenOf(t, groupRel))?.relPath ?? firstSection(t.children)?.relPath ?? ''
    try {
      const { rel, tree: next } = await window.pagebinder.recycle.restore(name, fallback)
      setTree(next)
      if (rel.endsWith('.page')) {
        const sec = rel.slice(0, rel.lastIndexOf('/'))
        setGroupRel(parentGroupRel(sec))
        setSectionRel(sec)
        await openPage(rel)
        return
      }
      // A section or group: show it. Until 1.2.5 it was opened as if it were a page, which left a
      // stray empty page.json in its folder (found 2026-11-07).
      await savePage()
      if (findNode(next.children, rel)?.kind === 'group') {
        await navigateGroup(next, rel)
      } else {
        setGroupRel(parentGroupRel(rel))
        await selectSection(next, rel)
      }
    } catch (err) {
      fail(err)
    }
  }

  /* ---------- search ---------- */

  const openSearchHit = useCallback(
    async (hit: SearchHit, query: string): Promise<void> => {
      const t = tree
      if (!t) return
      const terms = query.split(/\s+/).map((x) => x.trim()).filter(Boolean)
      if (hit.kind === 'group') {
        await navigateGroup(t, hit.rel)
        setSearch(null)
        return
      }
      if (hit.kind === 'section') {
        setGroupRel(parentGroupRel(hit.rel))
        await selectSection(t, hit.rel)
        setSearch(null)
        return
      }
      setGroupRel(parentGroupRel(hit.sectionRel))
      setSectionRel(hit.sectionRel)
      await openPage(hit.rel)
      setSearch({ terms, active: 0 })
    },
    [tree, navigateGroup, selectSection, openPage]
  )
  const onSearchMatches = useCallback((n: number) => setMatchCount(n), [])

  /** Row height or column width for the current cell or the highlighted cells, in pixels. */
  const sizeDialog = (what: 'row' | 'column', current: number | null, editor?: Editor | null): void => {
    const ed = editor ?? activeEditorRef.current
    if (!ed) return
    setDialog({
      kind: 'name',
      title: what === 'row' ? 'Row height' : 'Column width',
      label: what === 'row' ? 'Height in pixels, 10 or more (leave empty for the 25 px default)' : 'Width in pixels (leave empty for automatic)',
      initial: current ? String(current) : '',
      submitLabel: 'Apply',
      allowEmpty: true,
      onSubmit: (value) => {
        const n = value.trim() ? Math.max(what === 'row' ? 10 : 24, Math.round(Number(value))) : null
        if (value.trim() && !Number.isFinite(n)) return
        if (what === 'row') ed.chain().focus().setRowHeight(n).run()
        else ed.chain().focus().setColumnWidth(n).run()
      }
    })
  }
  const stepMatch = (delta: number): void => setSearch((s) => (s && matchCount ? { ...s, active: (s.active + delta + matchCount) % matchCount } : s))

  /** Add link or Edit link: Text to show and Address, as Office's Insert Hyperlink (see links.ts). */
  const linkDialog = useCallback((target: LinkTarget): void => {
    setDialog({
      kind: 'link',
      title: target.link ? 'Edit link' : 'Add link',
      text: target.text,
      fixedText: target.fixedText,
      address: target.link?.href ?? '',
      submitLabel: target.link ? 'Save' : 'Add',
      onSubmit: (text, address) => {
        // A link being edited keeps its own address when that is left as it was, whatever it is (a
        // pasted or older link can go elsewhere than a web page or email address): only a new or
        // changed address must be one PageBinder opens.
        const kept = target.link && address.trim() && address.trim() === target.link.href.trim() ? target.link.href : null
        const checked = kept !== null ? { ok: true as const, href: kept } : normaliseAddress(address)
        if (!checked.ok) return checked.message
        try {
          applyLink(target, text, checked.href, address.trim())
        } catch (err) {
          fail(err)
        }
        return null
      },
      onCancel: () => {
        if (!target.editor.isDestroyed) target.editor.view.focus()
      }
    })
  }, [])

  /**
   * Insert > Link… (Ctrl+K, Cmd+K on macOS): in the text box or table cell with the caret, edit the
   * link the caret is in, or add one to the highlighted text or at the caret. Elsewhere it says how.
   */
  const insertLink = useCallback((): void => {
    if (dialogRef.current) return
    const ed = activeEditorRef.current
    if (ed && !ed.isDestroyed && ed.view.dom.contains(document.activeElement)) linkDialog(linkTargetFromSelection(ed))
    else setError('To add a link, click in a text box or highlight the text to link, then choose Insert > Link.')
  }, [linkDialog])

  /* ---------- images, page setup, printing ---------- */

  function newId(): string {
    const bytes = new Uint8Array(12)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  }

  const placeImages = useCallback(
    (entries: FileEntry[], at?: { x: number; y: number }, display: 'inline' | 'card' = 'inline') => {
      if (!entries.length) return
      if (pageRef.current) pushHistory({ kind: 'objects', pageRel: pageRef.current.relPath, doc: pageRef.current.doc })
      setPage((cur) => {
        if (!cur) return cur
        const bottom = cur.doc.objects.reduce((acc, o) => Math.max(acc, o.y + (o.kind === 'image' ? o.height : 120)), 0)
        const x = at?.x ?? 96
        const y = at?.y ?? bottom + 16
        const objects = [
          ...cur.doc.objects,
          ...entries.map((e, i) => ({
            kind: 'image' as const,
            id: newId(),
            x: x + i * 24,
            y: y + i * (display === 'card' ? 56 : 24),
            width: display === 'card' ? 260 : 0,
            height: 0,
            name: e.name,
            originalName: e.originalName,
            ...(display === 'card' ? { display: 'card' as const } : {})
          }))
        ]
        return { ...cur, doc: { ...cur.doc, objects }, dirty: true, version: cur.version + 1 }
      })
      setSaveStatus('unsaved')
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => void savePage(), 500)
    },
    [savePage]
  )

  const addImageFiles = useCallback(
    async (files: File[]): Promise<FileEntry[]> => {
      const p = pageRef.current
      if (!p) return []
      const entries: FileEntry[] = []
      for (const file of files) {
        try {
          entries.push(await window.pagebinder.page.addImage(p.relPath, file.name || 'pasted-image.png', await file.arrayBuffer()))
        } catch (err) {
          fail(err)
        }
      }
      // The manifest is the record of every file in the folder; objects reference it by name.
      setPage((cur) => (cur ? { ...cur, doc: { ...cur.doc, manifest: { ...cur.doc.manifest, images: [...cur.doc.manifest.images, ...entries] } }, dirty: true, version: cur.version + 1 } : cur))
      return entries
    },
    []
  )

  const insertImage = useCallback(
    async (display: 'inline' | 'card' = 'inline', at?: { x: number; y: number }): Promise<void> => {
      const p = pageRef.current
      if (!p) return
      try {
        placeImages(await window.pagebinder.page.pickImages(p.relPath), at, display)
      } catch (err) {
        fail(err)
      }
    },
    [placeImages]
  )

  /**
   * Pictures already in the page's images folder are anchored in a text box at `at` (relative to its
   * text area), at their natural size up to half the box's text width.
   */
  const anchorPictures = useCallback(async (objectId: string, entries: (FileEntry & { width?: number; height?: number })[], at: { x: number; y: number }): Promise<void> => {
    const p = pageRef.current
    if (!p || !entries.length) return
    try {
      const sizes = await Promise.all(
        entries.map(
          (e) =>
            new Promise<{ w: number; h: number }>((resolve) => {
              const img = new Image()
              img.onload = () => resolve({ w: img.naturalWidth || 200, h: img.naturalHeight || 150 })
              img.onerror = () => resolve({ w: 200, h: 150 })
              img.src = window.pagebinder.fileUrl(`${p.relPath}/images/${e.name}`)
            })
        )
      )
      pushHistory({ kind: 'objects', pageRel: p.relPath, doc: p.doc })
      setPage((cur) => {
        if (!cur) return cur
        const objects = cur.doc.objects.map((o) => {
          if (o.id !== objectId || o.kind !== 'text') return o
          const area = textAreaWidth(o.width)
          let y = Math.round(at.y)
          const added: AnchoredPicture[] = entries.map((e, i) => {
            const s = sizes[i]!
            // A picture moved in from the page keeps its size (shrunk only to fit the text area);
            // a new one starts at its natural size up to half the text width.
            const e2 = entries[i]!
            const given = e2.width && e2.height ? { w: e2.width, h: e2.height } : null
            const width = given ? Math.max(16, Math.min(Math.round(given.w), area)) : Math.max(16, Math.min(s.w, Math.round(area / 2)))
            const height = given ? Math.max(16, Math.round((given.h * width) / Math.max(1, given.w))) : Math.max(16, Math.round((s.h * width) / Math.max(1, s.w)))
            const picture = { id: newId(), name: e.name, originalName: e.originalName, x: Math.round(Math.max(0, Math.min(area - width, at.x))), y, width, height }
            y += height + 8
            return picture
          })
          return { ...o, pictures: [...(o.pictures ?? []), ...added] }
        })
        const known = new Set(cur.doc.manifest.images.map((m) => m.name))
        // Only complete file records are added (a picture moved within the page has none to add).
        const images = [...cur.doc.manifest.images, ...entries.filter((e) => !known.has(e.name) && e.sha256).map(({ width: _w, height: _h, ...entry }) => entry)]
        return { ...cur, doc: { ...cur.doc, objects, manifest: { ...cur.doc.manifest, images } }, dirty: true, version: cur.version + 1 }
      })
      setSaveStatus('unsaved')
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => void savePage(), 500)
    } catch (err) {
      fail(err)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savePage])

  /** Paste the copied pictures into a text box, at `at` in its text area, keeping their size. */
  const pastePicturesIntoBox = useCallback(
    async (boxId: string, at: { x: number; y: number }): Promise<void> => {
      const clip = objectClipboard.current
      const p = pageRef.current
      if (!clip || !p) return
      const images = clip.objects.filter((o): o is Extract<CanvasObject, { kind: 'image' }> => o.kind === 'image' && o.display !== 'card')
      if (!images.length) return
      try {
        let entries: (FileEntry & { width?: number; height?: number })[]
        const otherNotebook = clip.fromRoot !== treeRef.current?.root
        if (otherNotebook || clip.fromRel !== p.relPath) {
          const copied = await window.pagebinder.page.copyFilesBetween(clip.fromRel, p.relPath, images.map((o) => ({ sub: 'images' as const, name: o.name, originalName: o.originalName })), otherNotebook ? clip.fromRoot : undefined)
          const byName = new Map(copied.map((c) => [c.from, c.entry]))
          entries = images.flatMap((o) => {
            const entry = byName.get(o.name)
            return entry ? [{ ...entry, width: o.width, height: o.height }] : []
          })
        } else {
          // Same page: the files are already in its folder (listed with it or not).
          entries = images.map((o) => {
            const known = p.doc.manifest.images.find((m) => m.name === o.name)
            return { ...(known ?? { name: o.name, originalName: o.originalName, size: 0, sha256: '', added: '' }), originalName: o.originalName, width: o.width, height: o.height }
          })
        }
        await anchorPictures(boxId, entries, at)
      } catch (err) {
        fail(err)
      }
    },
    [anchorPictures]
  )

  /** Pictures chosen from disk, anchored in a text box at `at`. */
  const insertTextPicture = useCallback(async (objectId: string, at: { x: number; y: number }): Promise<void> => {
    const p = pageRef.current
    if (!p) return
    try {
      await anchorPictures(objectId, await window.pagebinder.page.pickImages(p.relPath), at)
    } catch (err) {
      fail(err)
    }
  }, [anchorPictures])

  const placeFiles = useCallback(
    (results: { entry: FileEntry; mail?: MailMeta }[], at?: { x: number; y: number }) => {
      if (!results.length) return
      if (pageRef.current) pushHistory({ kind: 'objects', pageRel: pageRef.current.relPath, doc: pageRef.current.doc })
      setPage((cur) => {
        if (!cur) return cur
        const bottom = cur.doc.objects.reduce((acc, o) => Math.max(acc, o.y + (o.kind === 'image' ? o.height : 120)), 0)
        const objects = [
          ...cur.doc.objects,
          ...results.map(({ entry, mail }, i) => ({ kind: 'file' as const, id: newId(), x: at?.x ?? 96, y: (at?.y ?? bottom + 16) + i * 92, width: 300, name: entry.name, originalName: entry.originalName, ...(mail ? { mail } : {}) }))
        ]
        return { ...cur, doc: { ...cur.doc, objects }, dirty: true, version: cur.version + 1 }
      })
      setSaveStatus('unsaved')
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => void savePage(), 500)
    },
    [savePage]
  )

  const recordAttachments = (results: { entry: FileEntry; mail?: MailMeta }[]): void => {
    setPage((cur) =>
      cur ? { ...cur, doc: { ...cur.doc, manifest: { ...cur.doc.manifest, attachments: [...cur.doc.manifest.attachments, ...results.map((r) => r.entry)] } }, dirty: true, version: cur.version + 1 } : cur
    )
  }

  const addFilePaths = useCallback(async (paths: string[]): Promise<{ entry: FileEntry; mail?: MailMeta }[]> => {
    const p = pageRef.current
    if (!p || !paths.length) return []
    try {
      const results = await window.pagebinder.page.addFiles(p.relPath, paths)
      recordAttachments(results)
      return results
    } catch (err) {
      fail(err)
      return []
    }
  }, [])

  const addImagePaths = useCallback(async (paths: string[]): Promise<FileEntry[]> => {
    const p = pageRef.current
    if (!p || !paths.length) return []
    try {
      const entries = await window.pagebinder.page.addImagePaths(p.relPath, paths)
      setPage((cur) => (cur ? { ...cur, doc: { ...cur.doc, manifest: { ...cur.doc.manifest, images: [...cur.doc.manifest.images, ...entries] } }, dirty: true, version: cur.version + 1 } : cur))
      return entries
    } catch (err) {
      fail(err)
      return []
    }
  }, [])

  const insertFile = useCallback(
    async (at?: { x: number; y: number }): Promise<void> => {
      const p = pageRef.current
      if (!p) return
      try {
        const results = await window.pagebinder.page.pickFiles(p.relPath)
        recordAttachments(results)
        placeFiles(results, at)
      } catch (err) {
        fail(err)
      }
    },
    [placeFiles]
  )


  const applyPageSetup = (paper: PaperSettings, print: PrintSettings): void => {
    const p = pageRef.current
    if (!p) return
    onPageChange({ ...p.doc, paper, print }, { history: 'push' })
  }

  const setNotebookDefaultPaper = async (paper: PaperSettings): Promise<void> => {
    try {
      setTree(await window.pagebinder.notebook.setPaper(paper))
    } catch (err) {
      fail(err)
    }
  }

  const openPreview = useCallback(async (): Promise<void> => {
    const p = pageRef.current
    if (!p) return
    await savePage()
    const rel = pageRef.current?.relPath ?? p.relPath
    setPreviewUrl(window.pagebinder.fileUrl(`${rel}/page.html`))
  }, [savePage])

  const printPage = useCallback(async (): Promise<void> => {
    const p = pageRef.current
    if (!p) return
    try {
      await savePage()
      const cur = pageRef.current ?? p
      await window.pagebinder.print.print(cur.relPath, cur.doc.paper)
    } catch (err) {
      fail(err)
    }
  }, [savePage])

  const exportPdf = useCallback(async (): Promise<void> => {
    const p = pageRef.current
    if (!p) return
    try {
      await savePage()
      const cur = pageRef.current ?? p
      const out = await window.pagebinder.print.pdf(cur.relPath, cur.doc.paper, cur.doc.title)
      if (out) setError(`PDF saved to ${out}`)
    } catch (err) {
      fail(err)
    }
  }, [savePage])

  // Pasted images go into the text box being typed in, at the cursor, or else onto the page as
  // picture objects.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent): void => {
      if (!pageRef.current || !e.clipboardData) return
      // Pictures copied in PageBinder, pasted while typing in a text box, go into the box.
      if (clipMarker.current && e.clipboardData.getData('text/plain') === clipMarker.current) {
        const into = textBoxAtCursor()
        if (into) {
          e.preventDefault()
          e.stopPropagation()
          void pastePicturesIntoBox(into.id, into.at)
        }
        return
      }
      const files = Array.from(e.clipboardData.files)
      if (!files.length) return
      e.preventDefault()
      e.stopPropagation()
      const box = textBoxAtCursor()
      const withPath = files.map((f) => ({ file: f, path: window.pagebinder.file.pathFor(f) }))
      const imagePaths = withPath.filter((f) => f.path && isImageFile(f.file)).map((f) => f.path)
      const otherPaths = withPath.filter((f) => f.path && !isImageFile(f.file)).map((f) => f.path)
      const memoryImages = withPath.filter((f) => !f.path && isImageFile(f.file)).map((f) => f.file)
      const place = (entries: FileEntry[]): void => (box ? void anchorPictures(box.id, entries, box.at) : placeImages(entries))
      void (async () => {
        if (imagePaths.length) place(await addImagePaths(imagePaths))
        if (memoryImages.length) place(await addImageFiles(memoryImages))
        if (otherPaths.length) placeFiles(await addFilePaths(otherPaths))
      })()
    }
    document.addEventListener('paste', onPaste, true)
    return () => document.removeEventListener('paste', onPaste, true)
  }, [addImageFiles, addImagePaths, addFilePaths, placeImages, placeFiles, anchorPictures, pastePicturesIntoBox])

  // The background folder check may find changes made outside the app; refresh the tree when it does.
  useEffect(() => {
    return window.pagebinder.notebook.onTreeChanged(() => {
      if (tree) void window.pagebinder.notebook.reload().then(setTree).catch(() => undefined)
    })
  }, [tree])

  /* ---------- startup ---------- */

  // View > Align Page Left and View > Show Groups in Page List, kept for this computer by the main
  // process. Asked for before the first notebook opens, so the page does not start in one place and
  // jump to the other; a change heard first is newer.
  const [alignLeft, setAlignLeft] = useState(false)
  const [groupsInList, setGroupsInList] = useState(false)
  useEffect(() => {
    let heard = false
    void window.pagebinder.view.get().then((s) => {
      if (heard) return
      setAlignLeft(s.alignPageLeft)
      setGroupsInList(s.groupsInPageList)
    })
    return window.pagebinder.view.onChanged((s) => {
      heard = true
      setAlignLeft(s.alignPageLeft)
      setGroupsInList(s.groupsInPageList)
    })
  }, [])

  // The page list with groups is memoised (App redraws on every key typed on the page): it takes
  // its actions through this ref, kept current here, and values that change only when they must.
  const treeActions = useRef<PageTreeActions>(null!)
  const cutRelsMemo = useMemo(() => (copiedPages?.cut && copiedPages.root === tree?.root ? new Set(copiedPages.pages.map((p) => p.relPath)) : null), [copiedPages, tree?.root])
  treeActions.current = {
    onOpen: (rel) => void goToPage(rel),
    onAddPage: (sec) => void addPage(sec),
    onAddFromTemplate: (ref, sec) => void addPageFromTemplate(ref, sec),
    onPastePage: (sec) => void pastePage(sec),
    onPasteKey: (sec) => {
      if (!copiedPages || !pagesCopiedLast.current || (copiedPages.cut && copiedPages.root !== tree?.root)) return false
      void pastePage(sec)
      return true
    },
    onStartRename: setRenamingRel,
    onRename: (rel, title) => void renamePage(rel, title),
    onCancelRename: () => {
      freshPageRel.current = null
      setRenamingRel(null)
    },
    onHistory: (rel) => {
      void (async () => {
        await goToPage(rel)
        await openHistory()
      })()
    },
    onSaveAsTemplate: (p) => setTemplateFor(p),
    onCopyPages: (pages) => {
      if (treeRef.current) holdPages(pages, treeRef.current.root, false)
    },
    onCutPages: (pages) => {
      if (treeRef.current) holdPages(pages, treeRef.current.root, true)
    },
    onDeletePages: deletePages,
    onSetInactive: (pages, inactive) => void setPagesInactive(pages, inactive),
    onRenameContainer: renameNode,
    onMoveCopy: (node) => setMoveCopy({ mode: 'container', node }),
    onSetContainerInactive: (node, inactive) => void setContainerInactive(node, inactive),
    onSetColor: (rel, c) => void setColor(rel, c),
    onSetDefaultTemplate: (rel, ref) => void window.pagebinder.template.setSectionDefault(rel, ref).then(setTree).catch(fail),
    onDeleteContainer: deleteContainer
  }

  const startedRef = useRef(false)
  useEffect(() => {
    if (startedRef.current) return
    startedRef.current = true
    void window.pagebinder.notebook.startupRoot().then((root) => {
      if (root) void openRecent(root)
    })
  }, [openRecent])

  /* ---------- menu and window events ---------- */

  useEffect(() => {
    const offs = [
      window.pagebinder.onMenu('menu:newNotebook', () => void createNotebook()),
      window.pagebinder.onMenu('menu:openNotebook', () => void openNotebookFolder()),
      window.pagebinder.onMenu('menu:newPage', () => void addPage()),
      window.pagebinder.onMenu('menu:save', () => void savePage()),
      window.pagebinder.onMenu('menu:togglePageBorder', () => togglePageView('pageBorder')),
      window.pagebinder.onMenu('menu:toggleGrid', () => togglePageView('pageGrid')),
      window.pagebinder.onMenu('menu:insertImage', () => {
        // Typing in a text box: the pictures go into it, at the cursor.
        const box = textBoxAtCursor()
        void (box ? insertTextPicture(box.id, box.at) : insertImage())
      }),
      window.pagebinder.onMenu('menu:insertFile', () => void insertFile()),
      window.pagebinder.onMenu('menu:deleteObject', () => canvasCommands.current.deleteSelected()),
      window.pagebinder.onMenu('menu:undo', () => undo()),
      window.pagebinder.onMenu('menu:redo', () => redo()),
      window.pagebinder.onMenu('menu:zoomIn', () => setZoom((z) => clampZoom(z + 0.1))),
      window.pagebinder.onMenu('menu:zoomOut', () => setZoom((z) => clampZoom(z - 0.1))),
      window.pagebinder.onMenu('menu:zoomReset', () => setZoom(1)),
      window.pagebinder.onMenu('menu:history', () => void openHistory()),
      window.pagebinder.onMenu('menu:export', () => void savePage().then(() => setPanel('export'))),
      window.pagebinder.onMenu('menu:about', () => setAbout('about')),
      ...(['getting-started', 'readme', 'shortcuts', 'history-verify', 'recovery', 'description', 'dependencies', 'uninstall'] as const).map((d) => window.pagebinder.onMenu(`menu:doc:${d}`, () => setAbout(d))),
      window.pagebinder.onMenu('menu:recycle', () => setPanel('recycle')),
      window.pagebinder.onMenu('menu:verify', () => setPanel('verify')),
      window.pagebinder.onMenu('menu:properties', () => setPanel('properties')),
      window.pagebinder.onMenu('menu:insertTable', () => {
        if (!insertTableRef.current()) canvasCommands.current.insertTable()
      }),
      window.pagebinder.onMenu('menu:insertTextBox', () => canvasCommands.current.insertTextBox()),
      window.pagebinder.onMenu('menu:insertLink', () => insertLink()),
      window.pagebinder.onMenu('menu:pageSetup', () => setPageSetupOpen(true)),
      window.pagebinder.onMenu('menu:printPreview', () => void openPreview()),
      window.pagebinder.onMenu('menu:print', () => void printPage()),
    ]
    const onBlur = (): void => void savePage()
    const onUnload = (): void => {
      const p = pageRef.current
      if (p && p.dirty) void window.pagebinder.page.saveDraft(p.relPath, p.doc)
    }
    window.addEventListener('blur', onBlur)
    window.addEventListener('beforeunload', onUnload)
    return () => {
      offs.forEach((off) => off())
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('beforeunload', onUnload)
    }
  }, [addPage, createNotebook, openNotebookFolder, savePage, insertImage, insertFile, openPreview, printPage, exportPdf, undo, redo, openHistory, insertLink])

  /* ---------- render ---------- */

  if (!tree) {
    return (
      <>
        <Welcome onCreate={() => void createNotebook()} onOpen={() => void openNotebookFolder()} onOpenRecent={(r) => void openRecent(r)} onOpenTemplates={() => void openTemplatesNotebook()} onGettingStarted={() => setAbout('getting-started')} />
        {error && (
          <div className="error-bar">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}
        {dialog && <Dialog spec={dialog} onClose={() => setDialog(null)} />}
        {about && <AboutDialog initial={about} onClose={() => setAbout(null)} />}
      </>
    )
  }

  const children = childrenOf(tree, groupRel)
  const section = findSection(tree, sectionRel)
  const exportScopes: ExportScope[] = [
    ...(page ? [{ label: `This page: ${page.doc.title || 'Untitled page'}`, rel: page.relPath }] : []),
    ...(section ? [{ label: `Section: ${section.name}`, rel: section.relPath }] : []),
    ...(groupRel ? [{ label: `Group: ${groupPath(tree, groupRel).slice(-1)[0]?.name ?? groupRel}`, rel: groupRel }] : []),
    { label: `Notebook: ${tree.meta.name}`, rel: '' }
  ]
  const counts = {
    sections: children.filter((c) => c.kind === 'section').length,
    pages: children.reduce((n, c) => n + (c.kind === 'section' ? c.pages.length : 0), 0)
  }

  return (
    <ActiveEditorProvider>
      <div className="app">
        <Toolbar
          notebookName={tree.meta.name}
          saveStatus={saveStatus}
          hasPage={!!page}
          templateMode={templateMode}
          onSwitchNotebook={() => void switchNotebook()}
          onUndo={undo}
          onRedo={redo}
          zoom={zoom}
          onZoom={(z) => setZoom(clampZoom(z))}
          drawTool={drawTool}
          onDrawTool={setDrawTool}
          hasShapeSelection={selectionInfo.shapes > 0}
          onShapeStyle={(style) => canvasCommands.current.styleShapes(style)}
        />
        <EditorBridge insertTable={insertTableRef} editorRef={activeEditorRef} />
        <Breadcrumb
          notebookName={tree.meta.name}
          path={groupPath(tree, groupRel)}
          counts={counts}
          right={
            <>
              {templateMode && (
                <span className="muted small template-hint" title="Edit a template here to change every page made from it later. Pages already made from it keep their own content.">
                  Edits apply to pages made later
                </span>
              )}
              <SearchBox sectionRel={sectionRel} sectionName={section?.name} onOpen={(hit, q) => void openSearchHit(hit, q)} />
            </>
          }
          onNavigate={(rel) => void navigateGroup(tree, rel)}
        />
        <SectionTabs
          key={tree.root}
          children={children}
          activeSectionRel={sectionRel}
          onSelectSection={(rel) => void selectSection(tree, rel)}
          onOpenGroup={(rel) => void navigateGroup(tree, rel)}
          onAddSection={addSection}
          onAddGroup={addGroup}
          onRename={renameNode}
          onSetColor={(rel, c) => void setColor(rel, c)}
          onSetInactive={(node, inactive) => void setContainerInactive(node, inactive)}
          templates={templates}
          onSetDefaultTemplate={(rel, ref) => void window.pagebinder.template.setSectionDefault(rel, ref).then(setTree).catch(fail)}
          onMoveCopy={(node) => setMoveCopy({ mode: 'container', node })}
          onDelete={deleteContainer}
          templateMode={templateMode}
        />
        {error && (
          <div className="error-bar">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}
        {page?.notices.map((n, i) => (
          <div key={i} className={`notice ${n.kind}`}>
            <span>{n.message}</span>
            {n.kind === 'draft-available' ? (
              <span className="notice-actions">
                <button type="button" className="primary" onClick={restoreDraft}>
                  Restore
                </button>
                <button type="button" onClick={discardDraft}>
                  Discard
                </button>
              </span>
            ) : (
              <button type="button" onClick={() => setPage((cur) => (cur ? { ...cur, notices: cur.notices.filter((x) => x !== n) } : cur))}>
                Dismiss
              </button>
            )}
          </div>
        ))}
        {search && page && (
          <div className="notice search-bar">
            <span>
              {matchCount ? `${search.active + 1} of ${matchCount} ${matchCount === 1 ? 'match' : 'matches'}` : 'No matches on this page'} for “{search.terms.join(' ')}”
            </span>
            <span className="notice-actions">
              <button type="button" disabled={!matchCount} onClick={() => stepMatch(-1)} title="Previous match">
                ↑
              </button>
              <button type="button" disabled={!matchCount} onClick={() => stepMatch(1)} title="Next match">
                ↓
              </button>
              <button type="button" onClick={() => setSearch(null)}>
                Done
              </button>
            </span>
          </div>
        )}
        <div className="body">
          {page ? (
            <Canvas
              key={canvasEpoch}
              doc={page.doc}
              pageRel={page.relPath}
              missing={page.missing}
              showBorder={showBorder}
              showGrid={showGrid}
              alignLeft={alignLeft}
              zoom={zoom}
              onZoom={setZoom}
              search={search}
              onSearchMatches={onSearchMatches}
              commands={canvasCommands}
              onSizeDialog={sizeDialog}
              drawTool={drawTool}
              onDrawTool={setDrawTool}
              onSelectionInfo={onSelectionInfo}
              onInsertPicture={(display, at) => void insertImage(display, at)}
              onInsertFile={(at) => void insertFile(at)}
              onCopyObjects={copyObjects}
              onCopyPicture={copyAnchoredPicture}
              onPasteObjects={(at) => void pasteObjects(at)}
              canPaste={canPaste}
              canPastePicture={canPastePicture}
              onPastePictureIntoBox={(id, at) => void pastePicturesIntoBox(id, at)}
              onSignature={(ed) => void insertSignature(ed)}
              onPrintout={(o) => void insertPrintout(o)}
              onInsertTextPicture={(id, at) => void insertTextPicture(id, at)}
              onLinkDialog={linkDialog}
              onChange={onPageChange}
              onAddImages={addImageFiles}
              onAnchorPictures={(id, entries, at) => void anchorPictures(id, entries, at)}
              onAddImagePaths={addImagePaths}
              onAddFiles={addFilePaths}
            />
          ) : (
            <div className="empty-canvas">
              {section ? (
                <button type="button" className="primary" onClick={() => void addPage()}>
                  Add a page to {section.name}
                </button>
              ) : groupRel ? (
                <p className="muted">This group has no sections yet.</p>
              ) : (
                <p className="muted">Add a section with the + button above.</p>
              )}
            </div>
          )}
          {groupsInList ? (
            // View > Show Groups in Page List: the whole notebook, its groups and sections folding.
            <PageTree
              key={tree.root}
              tree={tree}
              activeRel={page?.relPath ?? null}
              renamingRel={renamingRel}
              cutRels={cutRelsMemo}
              copiedPageTitle={copiedPages && (copiedPages.root === tree.root || !copiedPages.cut) ? (copiedPages.pages.length === 1 ? copiedPages.pages[0]!.title || 'Untitled page' : `${copiedPages.pages.length} ${templateMode ? 'templates' : 'pages'}`) : null}
              templates={templates}
              templateMode={templateMode}
              actions={treeActions}
            />
          ) : (
            <PageList
              section={section}
              activeRel={page?.relPath ?? null}
              renamingRel={renamingRel}
              onOpen={(rel) => void openPage(rel)}
              onAdd={() => void addPage()}
              onStartRename={setRenamingRel}
              onRename={(rel, title) => void renamePage(rel, title)}
              onCancelRename={() => {
                freshPageRel.current = null
                setRenamingRel(null)
              }}
              onHistory={(rel) => {
                void (async () => {
                  await openPage(rel)
                  await openHistory()
                })()
              }}
              templates={templates}
              templateMode={templateMode}
              onAddFromTemplate={(ref) => void addPageFromTemplate(ref)}
              onSaveAsTemplate={(p) => setTemplateFor(p)}
              onCopyPages={(pages) => holdPages(pages, tree.root, false)}
              onCutPages={(pages) => holdPages(pages, tree.root, true)}
              cutRels={copiedPages?.cut && copiedPages.root === tree.root ? new Set(copiedPages.pages.map((p) => p.relPath)) : null}
              onDeletePages={deletePages}
              onSetInactive={(pages, inactive) => void setPagesInactive(pages, inactive)}
              onPastePage={() => void pastePage()}
              copiedPageTitle={copiedPages && (copiedPages.root === tree.root || !copiedPages.cut) ? (copiedPages.pages.length === 1 ? copiedPages.pages[0]!.title || 'Untitled page' : `${copiedPages.pages.length} ${templateMode ? 'templates' : 'pages'}`) : null}
            />
          )}
        </div>
        {dialog && <Dialog spec={dialog} onClose={() => setDialog(null)} />}
        {pageSetupOpen && page && (
          <PageSetupDialog
            paper={page.doc.paper}
            print={page.doc.print}
            onApply={applyPageSetup}
            onSetDefault={(paper) => void setNotebookDefaultPaper(paper)}
            onClose={() => setPageSetupOpen(false)}
          />
        )}
        {panel === 'history' && page && (
          <HistoryPanel pageRel={page.relPath} pageTitle={page.doc.title} onRestore={(n) => void restoreVersion(n)} onCopy={(n) => void copyVersion(n)} onClose={() => setPanel(null)} />
        )}
        {panel === 'recycle' && <RecyclePanel onRestore={restoreRecycled} onClose={() => setPanel(null)} />}
        {about && <AboutDialog initial={about} onClose={() => setAbout(null)} />}
        {moveCopy && (
          <MoveCopyDialog
            tree={tree}
            mode={moveCopy.mode}
            subject={moveCopy.mode === 'page' ? moveCopy.page.title || 'Untitled page' : moveCopy.node.name}
            currentRel={moveCopy.mode === 'page' ? moveCopy.page.relPath.slice(0, moveCopy.page.relPath.lastIndexOf('/')) : parentGroupRel(moveCopy.node.relPath)}
            excludeRel={moveCopy.mode === 'container' ? moveCopy.node.relPath : undefined}
            onMove={(target) => (moveCopy.mode === 'page' ? movePageTo(moveCopy.page.relPath, target, false) : moveContainerTo(moveCopy.node, target, false))}
            onCopy={(target) => (moveCopy.mode === 'page' ? movePageTo(moveCopy.page.relPath, target, true) : moveContainerTo(moveCopy.node, target, true))}
            onClose={() => setMoveCopy(null)}
          />
        )}
        {templateFor && <TemplateDialog initialName={templateFor.title || 'Untitled page'} onSave={(templateSectionRel, name) => saveTemplate(templateFor, templateSectionRel, name)} onClose={() => setTemplateFor(null)} />}
        {panel === 'export' && (
          <ExportDialog
            scopes={exportScopes}
            onExport={(scopeRel, format) => {
              const label = exportScopes.find((s) => s.rel === scopeRel)?.label ?? tree.meta.name
              return window.pagebinder.print.exportPages(scopeRel, format, label.replace(/^(This page|Section|Group|Notebook): /, '')).catch((err: unknown) => {
                fail(err)
                return null
              })
            }}
            onClose={() => setPanel(null)}
          />
        )}
        {panel === 'properties' && tree && <NotebookPropertiesDialog name={tree.meta.name} onClose={() => setPanel(null)} />}
        {panel === 'verify' && <VerifyPanel onClose={() => setPanel(null)} onRebuildIndex={() => void window.pagebinder.search.rebuild()} />}
        {previewUrl && page && (
          <PrintPreview
            url={previewUrl}
            title={page.doc.title}
            onPrint={() => void printPage()}
            onPdf={() => void exportPdf()}
            onPageSetup={() => {
              setPreviewUrl(null)
              setPageSetupOpen(true)
            }}
            onClose={() => setPreviewUrl(null)}
          />
        )}
      </div>
    </ActiveEditorProvider>
  )
}

/** Exposes the active editor to handlers that live outside the provider. */
function EditorBridge({ insertTable, editorRef }: { insertTable: React.MutableRefObject<() => boolean>; editorRef: React.MutableRefObject<Editor | null> }): null {
  const { editor } = useActiveEditor()
  editorRef.current = editor
  insertTable.current = () => !!editor && editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: false }).run()
  return null
}

export { parentGroupRel }
