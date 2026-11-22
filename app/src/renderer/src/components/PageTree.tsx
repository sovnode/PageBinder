import type { JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NotebookTree, PageRef, TreeChild } from '@shared/types'
import { ancestorsOf, flattenTree, isOpen, openAncestors, pageRange, pruneOverrides, remapOverrides, withOpen, type OpenOverrides, type PageRow } from '@shared/pageTree'
import { remapRelPrefix, sectionOfPage } from '@shared/treePaths'
import { ContextMenu } from './ContextMenu'
import { RenameRow, addMenuItems, offeredTemplates, pageMenuItems } from './pageMenus'
import { GROUP_COLOR, INACTIVE_GREY, containerMenuItems } from './containerMenu'
import { loadOpenOverrides, onOpenStateRemap, saveOpenOverrides } from '../pageTreeStore'
import { findNode, formatDate, formatDateTime } from '../tree'
import type { TemplateInfo } from '../../../preload/api'

/**
 * View > Show Groups in Page List: the page list shows the whole notebook as one folding list, in
 * place of the open section's pages (PageList, unchanged, when the option is off). Groups and
 * sections fold and unfold, several at once; clicking a group never moves the tabs. A section's
 * heading carries its colour, its page count, and a + that adds a page to that section. Clicking a
 * page opens it wherever it is, and the tabs and breadcrumb follow it there (App's goToPage).
 *
 * Which rows are open is kept per notebook on this computer (pageTreeStore.ts). When the open page
 * changes, the sections and groups that hold it open, so it is in view; only then, so the user can
 * still fold them.
 *
 * App redraws on every key typed on the page, so this list and its rows are memoised: the actions
 * come through one ref that never changes, and each row takes plain values only.
 */

/** What the list asks of the window. Each acts on the page's or section's own place in the notebook. */
export interface PageTreeActions {
  onOpen: (rel: string) => void
  onAddPage: (sectionRel: string) => void
  onAddFromTemplate: (ref: string, sectionRel: string) => void
  onPastePage: (sectionRel: string) => void
  /**
   * Ctrl+V (Cmd+V) on a row: paste the copied or cut pages into this section when pages were copied
   * after any objects, and say whether it did. Otherwise the key goes on to the page, which pastes
   * the objects copied last.
   */
  onPasteKey: (sectionRel: string) => boolean
  onStartRename: (rel: string) => void
  onRename: (rel: string, title: string) => void
  onCancelRename: () => void
  onHistory: (rel: string) => void
  onSaveAsTemplate: (page: PageRef) => void
  onCopyPages: (pages: PageRef[]) => void
  onCutPages: (pages: PageRef[]) => void
  onDeletePages: (pages: PageRef[]) => void
  onSetInactive: (pages: PageRef[], inactive: boolean) => void
  onRenameContainer: (rel: string) => void
  onMoveCopy: (node: TreeChild) => void
  onSetContainerInactive: (node: TreeChild, inactive: boolean) => void
  onSetColor: (rel: string, color: string) => void
  onSetDefaultTemplate: (rel: string, ref: string | null) => void
  onDeleteContainer: (node: TreeChild) => void
}

interface PageTreeProps {
  tree: NotebookTree
  activeRel: string | null
  renamingRel: string | null
  /** Pages waiting to be moved by a paste, shown dimmed. */
  cutRels: Set<string> | null
  copiedPageTitle: string | null
  templates: TemplateInfo[]
  templateMode: boolean
  /** The window's actions, kept current by App; the ref itself never changes. */
  actions: { readonly current: PageTreeActions }
}

/** Left padding of a row, by depth: a section's pages line up with its name. */
const containerPad = (depth: number): number => 8 + depth * 16
const pagePad = (depth: number, sub: boolean): number => 20 + depth * 16 + (sub ? 16 : 0)

/** Every row's height in pixels (styles.css gives the rows this height). */
const ROW_HEIGHT = 30

/** The row with this rel, in the list's body. */
function rowElement(body: HTMLElement | null, rel: string): HTMLElement | null {
  return body?.querySelector<HTMLElement>(`[data-rel="${CSS.escape(rel)}"]`) ?? null
}

interface RowHandlers {
  onToggle: (rel: string) => void
  onContainerMenu: (e: ReactMouseEvent, rel: string) => void
  onAdd: (e: ReactMouseEvent, sectionRel: string) => void
  onAddMenu: (e: ReactMouseEvent, sectionRel: string) => void
  onPageClick: (e: ReactMouseEvent, rel: string) => void
  onPageDoubleClick: (e: ReactMouseEvent, rel: string) => void
  onPageMenu: (e: ReactMouseEvent, rel: string) => void
  onRowFocus: (rel: string) => void
}

const GroupRowView = memo(function GroupRowView(p: { rel: string; top: number; name: string; depth: number; posinset: number; setsize: number; open: boolean; count: number; inactive: boolean; holdsOpen: boolean; focused: boolean; h: RowHandlers }): JSX.Element {
  return (
    <div
      role="treeitem"
      aria-level={p.depth + 1}
      aria-setsize={p.setsize}
      aria-posinset={p.posinset}
      aria-expanded={p.open}
      data-rel={p.rel}
      tabIndex={p.focused ? 0 : -1}
      className={`tree-row tree-group${p.inactive ? ' inactive' : ''}${p.holdsOpen ? ' holds-open' : ''}`}
      style={{ top: p.top, paddingLeft: containerPad(p.depth) }}
      title={`${p.name}: section group, ${p.count} ${p.count === 1 ? 'page' : 'pages'}${p.inactive ? ' (inactive; right-click to mark it active)' : ''}`}
      onClick={() => p.h.onToggle(p.rel)}
      onContextMenu={(e) => p.h.onContainerMenu(e, p.rel)}
      onFocus={() => p.h.onRowFocus(p.rel)}
    >
      <span className="tree-chevron" aria-hidden="true">{p.open ? '▾' : '▸'}</span>
      <span className="folder-icon" aria-hidden="true" style={{ color: p.inactive ? INACTIVE_GREY : GROUP_COLOR }}>▣</span>
      <span className="tree-name">{p.name}</span>
      <span className="tree-count">{p.count}</span>
    </div>
  )
})

const SectionRowView = memo(function SectionRowView(p: { rel: string; top: number; name: string; color: string; depth: number; posinset: number; setsize: number; open: boolean; count: number; inactive: boolean; holdsOpen: boolean; focused: boolean; templateMode: boolean; h: RowHandlers }): JSX.Element {
  return (
    <div
      role="treeitem"
      aria-level={p.depth + 1}
      aria-setsize={p.setsize}
      aria-posinset={p.posinset}
      aria-expanded={p.open}
      data-rel={p.rel}
      tabIndex={p.focused ? 0 : -1}
      className={`tree-row tree-section${p.inactive ? ' inactive' : ''}${p.holdsOpen ? ' holds-open' : ''}`}
      style={{ top: p.top, paddingLeft: containerPad(p.depth) }}
      title={`${p.name}: ${p.count} ${p.count === 1 ? (p.templateMode ? 'template' : 'page') : p.templateMode ? 'templates' : 'pages'}${p.inactive ? ' (inactive section; right-click to mark it active)' : ''}`}
      onClick={() => p.h.onToggle(p.rel)}
      onContextMenu={(e) => p.h.onContainerMenu(e, p.rel)}
      onFocus={() => p.h.onRowFocus(p.rel)}
    >
      <span className="tree-chevron" aria-hidden="true">{p.open ? '▾' : '▸'}</span>
      <span className="tree-color" aria-hidden="true" style={{ background: p.inactive ? INACTIVE_GREY : p.color }} />
      <span className="tree-name">{p.name}</span>
      <span className="tree-count">{p.count}</span>
      <button
        type="button"
        className="tree-add"
        tabIndex={-1}
        aria-label={`${p.templateMode ? 'New template' : 'Add a page'} in ${p.name}`}
        title={p.templateMode ? `New template in ${p.name} (and paste)` : `Add a page to ${p.name} (templates and paste)`}
        onClick={(e) => {
          e.stopPropagation()
          p.h.onAdd(e, p.rel)
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.stopPropagation()
          p.h.onAddMenu(e, p.rel)
        }}
      >
        +
      </button>
    </div>
  )
})

const PageRowView = memo(function PageRowView(p: {
  rel: string
  top: number
  title: string
  modified: string
  inactive: boolean
  depth: number
  sub: boolean
  color: string
  posinset: number
  setsize: number
  active: boolean
  selected: boolean
  /** Shown as selected: one of several, or a single selected page that is not the open one (as in the page list). */
  showSelected: boolean
  cut: boolean
  focused: boolean
  h: RowHandlers
}): JSX.Element {
  return (
    <div
      role="treeitem"
      aria-level={p.depth + 1}
      aria-setsize={p.setsize}
      aria-posinset={p.posinset}
      aria-selected={p.selected}
      aria-current={p.active ? 'page' : undefined}
      data-rel={p.rel}
      tabIndex={p.focused ? 0 : -1}
      className={`page-row tree-page${p.active ? ' on' : ''}${p.showSelected ? ' selected' : ''}${p.cut ? ' cut' : ''}${p.sub ? ' sub' : ''}${p.inactive ? ' inactive' : ''}`}
      style={{ top: p.top, paddingLeft: pagePad(p.depth, p.sub), ...(p.active ? { borderLeftColor: p.color } : {}) }}
      title={`${p.inactive ? 'Inactive (right-click to mark it active). ' : ''}Last edited ${formatDateTime(p.modified)}. Ctrl-click (Cmd-click on a Mac) or Shift-click to select several.`}
      onClick={(e) => p.h.onPageClick(e, p.rel)}
      onDoubleClick={(e) => p.h.onPageDoubleClick(e, p.rel)}
      onContextMenu={(e) => p.h.onPageMenu(e, p.rel)}
      onFocus={() => p.h.onRowFocus(p.rel)}
    >
      <span className="page-title-text">{p.title || 'Untitled page'}</span>
      <span className="page-date">{formatDate(p.modified)}</span>
    </div>
  )
})

function PageTreeView({ tree, activeRel, renamingRel, cutRels, copiedPageTitle, templates, templateMode, actions }: PageTreeProps): JSX.Element {
  const notebookId = tree.meta.id
  // Open and closed rows, as changes from the starting state; those of sections and groups the
  // notebook no longer has are dropped when the list first shows.
  const [overrides, setOverrides] = useState<OpenOverrides>(() => pruneOverrides(loadOpenOverrides(notebookId), tree))
  const firstSave = useRef(true)
  useEffect(() => {
    // The pruned state is written at once only when pruning changed it; later every change is kept.
    if (firstSave.current) {
      firstSave.current = false
      const stored = loadOpenOverrides(notebookId)
      if (stored.size === overrides.size && [...overrides].every(([r, o]) => stored.get(r) === o)) return
    }
    saveOpenOverrides(notebookId, overrides)
  }, [notebookId, overrides])
  // A section or group renamed or moved takes its open state, and that of everything in it, along.
  // The last one is kept, to tell the open page following it there from another page opened.
  const lastRemap = useRef<{ from: string; to: string } | null>(null)
  useEffect(
    () =>
      onOpenStateRemap((id, from, to) => {
        if (id !== notebookId) return false
        lastRemap.current = { from, to }
        setOverrides((o) => remapOverrides(o, from, to))
        return true
      }),
    [notebookId]
  )

  // Every page in the notebook by rel, to tell a page renamed in place from another page opened.
  const pageIds = useMemo(() => {
    const ids = new Map<string, string>()
    const walk = (children: TreeChild[]): void => {
      for (const c of children) {
        if (c.kind === 'group') walk(c.children)
        else for (const p of c.pages) ids.set(p.relPath, p.id)
      }
    }
    walk(tree.children)
    return ids
  }, [tree])

  // When another page is opened (from this list, a search, a new page, undo), the sections and
  // groups that hold it open and it scrolls into view; done while drawing, so the selection below
  // sees the open page among the rows straight away. The same page renamed or moved within its
  // section (its folder follows its name), or carried along by its section or group being renamed
  // or moved, is not another page: rows the user folded stay folded.
  const revealRel = useRef<string | null>(null)
  const [seen, setSeen] = useState<{ rel: string | null; id: string | null } | undefined>(undefined)
  if (seen === undefined || seen.rel !== activeRel) {
    const id = activeRel ? (pageIds.get(activeRel) ?? null) : null
    const moved = lastRemap.current
    const carried = !!seen?.rel && !!activeRel && !!moved && remapRelPrefix(seen.rel, moved.from, moved.to) === activeRel
    const samePage = carried || (!!seen?.rel && !!activeRel && sectionOfPage(seen.rel) === sectionOfPage(activeRel) && (id === null || id === seen.id))
    setSeen({ rel: activeRel, id: id ?? (samePage ? (seen?.id ?? null) : null) })
    if (activeRel && !samePage) {
      setOverrides((o) => openAncestors(o, tree.children, activeRel))
      revealRel.current = activeRel
    }
  }

  const rows = useMemo(() => flattenTree(tree.children, overrides), [tree, overrides])
  const rowIndex = useMemo(() => new Map(rows.map((r, i) => [r.rel, i])), [rows])
  const holding = useMemo(() => new Set(activeRel ? ancestorsOf(activeRel) : []), [activeRel])

  // Only the rows in sight (and as many again above and below) are drawn: a notebook of 500 groups,
  // all open, has 6,500 rows. Every row is ROW_HEIGHT tall, so a row's place follows from its index.
  const bodyRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 800 })
  const measure = useCallback((): void => {
    const body = bodyRef.current
    if (body) setView((v) => (v.top === body.scrollTop && v.height === body.clientHeight ? v : { top: body.scrollTop, height: body.clientHeight }))
  }, [])
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    return () => observer.disconnect()
  }, [measure])
  /** Scroll the least needed to bring row `i` into sight. */
  const scrollToIndex = (i: number): void => {
    const body = bodyRef.current
    if (!body) return
    const y = i * ROW_HEIGHT
    if (y < body.scrollTop) body.scrollTop = y
    else if (y + ROW_HEIGHT > body.scrollTop + body.clientHeight) body.scrollTop = y + ROW_HEIGHT - body.clientHeight
    measure()
  }
  // In the drawing where the open page changed (its ancestors, opened above, are in the rows by
  // then), and only then: a reveal left waiting would scroll the list later, on some unrelated fold
  // or save, away from where the user is looking.
  useLayoutEffect(() => {
    const rel = revealRel.current
    if (!rel) return
    revealRel.current = null
    const i = rowIndex.get(rel)
    if (i !== undefined) scrollToIndex(i)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowIndex, activeRel])

  // Selected pages, as in the page list: a click selects one page and opens it; Ctrl-click (Cmd-click
  // on a Mac) adds or removes one; Shift-click selects the pages shown from the last click, across
  // sections too. Only pages in view stay selected.
  const [selected, setSelected] = useState<Set<string>>(() => new Set(activeRel ? [activeRel] : []))
  const anchor = useRef<string | null>(activeRel)
  const lastActive = useRef(activeRel)
  useEffect(() => {
    const opened = activeRel !== lastActive.current
    lastActive.current = activeRel
    setSelected((cur) => {
      const live = (rel: string): boolean => rows[rowIndex.get(rel) ?? -1]?.kind === 'page'
      // A page opened some other way (search, a new page) starts a new selection.
      if (opened && activeRel && live(activeRel) && !cur.has(activeRel)) {
        anchor.current = activeRel
        return new Set([activeRel])
      }
      const next = new Set([...cur].filter(live))
      if (activeRel && live(activeRel) && !next.size) next.add(activeRel)
      return next.size === cur.size && [...next].every((r) => cur.has(r)) ? cur : next
    })
  }, [rows, rowIndex, activeRel])

  // The row that takes the keyboard (one row is in the Tab order at a time).
  const [focusRel, setFocusRel] = useState<string | null>(null)
  const focusKey = focusRel && rowIndex.has(focusRel) ? focusRel : activeRel && rowIndex.has(activeRel) ? activeRel : (rows[0]?.rel ?? null)
  const pendingFocus = useRef<string | null>(null)
  const focusRow = (rel: string): void => {
    const i = rowIndex.get(rel)
    if (i !== undefined) scrollToIndex(i)
    const el = rowElement(bodyRef.current, rel)
    if (el) el.focus({ preventScroll: true })
    else pendingFocus.current = rel
    setFocusRel(rel)
  }
  useLayoutEffect(() => {
    const rel = pendingFocus.current
    if (!rel) return
    if (!rowIndex.has(rel)) pendingFocus.current = null
    const el = rowElement(bodyRef.current, rel)
    if (!el) return
    pendingFocus.current = null
    el.focus({ preventScroll: true })
  })

  const [menu, setMenu] = useState<{ x: number; y: number; rel: string } | null>(null)
  const [addMenu, setAddMenu] = useState<{ x: number; y: number; sectionRel: string } | null>(null)
  const [containerMenu, setContainerMenu] = useState<{ x: number; y: number; rel: string } | null>(null)

  // The latest state, for the rows' handlers, which never change.
  const now = useRef({ rows, rowIndex, selected, activeRel, copiedPageTitle, templates, templateMode, tree })
  now.current = { rows, rowIndex, selected, activeRel, copiedPageTitle, templates, templateMode, tree }

  const pageOf = (rel: string): PageRef | undefined => {
    const r = now.current.rows[now.current.rowIndex.get(rel) ?? -1]
    return r?.kind === 'page' ? r.page : undefined
  }
  /** The selected pages when `around` is one of several selected, else `around` alone. */
  const selectedPages = (around: PageRef): PageRef[] => {
    const sel = now.current.selected
    if (!sel.has(around.relPath) || sel.size < 2) return [around]
    return now.current.rows.filter((r): r is PageRow => r.kind === 'page' && sel.has(r.rel)).map((r) => r.page)
  }
  const toggle = (rel: string, open?: boolean): void => {
    const row = now.current.rows[now.current.rowIndex.get(rel) ?? -1]
    if (!row || row.kind === 'page') return
    setOverrides((o) => {
      const want = open ?? !isOpen(o, row.kind, rel)
      return isOpen(o, row.kind, rel) === want ? o : withOpen(o, row.kind, rel, want)
    })
  }
  const choosePage = (e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }, rel: string): void => {
    const { rows: all, activeRel: open } = now.current
    if (e.shiftKey) {
      const start = anchor.current && pageOf(anchor.current) ? anchor.current : open
      const run = start ? pageRange(all, start, rel) : []
      if (run.length) {
        setSelected(new Set(run))
        return
      }
    }
    if (e.metaKey || e.ctrlKey) {
      setSelected((cur) => {
        const next = new Set(cur)
        if (next.has(rel)) next.delete(rel)
        else next.add(rel)
        return next
      })
      anchor.current = rel
      return
    }
    setSelected(new Set([rel]))
    anchor.current = rel
    actions.current.onOpen(rel)
  }
  const openPageMenu = (x: number, y: number, rel: string): void => {
    // Right-clicking a page outside the selection selects just that page, as in Explorer.
    if (!now.current.selected.has(rel)) {
      setSelected(new Set([rel]))
      anchor.current = rel
    }
    setMenu({ x, y, rel })
  }
  const add = (x: number, y: number, sectionRel: string, menuAlways: boolean): void => {
    const { templates: t, templateMode: tm, copiedPageTitle: copied } = now.current
    if (menuAlways || offeredTemplates(t, tm).length || copied) setAddMenu({ x, y, sectionRel })
    else actions.current.onAddPage(sectionRel)
  }

  // Stable handlers for the memoised rows: they read the state above through `now`.
  const handlersRef = useRef<RowHandlers | null>(null)
  if (!handlersRef.current) {
    handlersRef.current = {
      onToggle: (rel) => toggleRef.current(rel),
      onContainerMenu: (e, rel) => {
        e.preventDefault()
        setContainerMenu({ x: e.clientX, y: e.clientY, rel })
      },
      onAdd: (e, sectionRel) => addRef.current(e.clientX, e.clientY, sectionRel, false),
      onAddMenu: (e, sectionRel) => {
        e.preventDefault()
        addRef.current(e.clientX, e.clientY, sectionRel, true)
      },
      onPageClick: (e, rel) => chooseRef.current(e, rel),
      onPageDoubleClick: (e, rel) => {
        if (!e.shiftKey && !e.metaKey && !e.ctrlKey) actions.current.onStartRename(rel)
      },
      onPageMenu: (e, rel) => {
        e.preventDefault()
        pageMenuRef.current(e.clientX, e.clientY, rel)
      },
      onRowFocus: (rel) => setFocusRel(rel)
    }
  }
  const toggleRef = useRef(toggle)
  toggleRef.current = toggle
  const addRef = useRef(add)
  addRef.current = add
  const chooseRef = useRef(choosePage)
  chooseRef.current = choosePage
  const pageMenuRef = useRef(openPageMenu)
  pageMenuRef.current = openPageMenu
  const h = handlersRef.current

  /** The row that holds `i` (the nearest one above it, one level up), or -1. */
  const parentIndex = (i: number): number => {
    const depth = rows[i]!.depth
    for (let j = i - 1; j >= 0; j--) if (rows[j]!.depth < depth) return j
    return -1
  }

  // The keys the list handles go no further: Canvas listens on the window and would delete, copy,
  // cut, or paste the page's selected objects.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    const target = e.target as HTMLElement
    // The name box keeps its own keys, and a section's + (focused by a click) its Enter and Space.
    if (target.tagName === 'INPUT' || (target.tagName === 'BUTTON' && (e.key === 'Enter' || e.key === ' '))) return
    const rel = target.closest<HTMLElement>('[data-rel]')?.dataset['rel']
    const i = rel === undefined ? undefined : rowIndex.get(rel)
    if (rel === undefined || i === undefined) return
    const row = rows[i]!
    const mod = e.ctrlKey || e.metaKey
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
    const moveTo = (j: number): void => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, j))]
      if (!next) return
      focusRow(next.rel)
      // Shift with Up or Down selects the pages from the last one clicked.
      if (e.shiftKey && next.kind === 'page') {
        const start = anchor.current && pageOf(anchor.current) ? anchor.current : row.kind === 'page' ? row.rel : next.rel
        anchor.current = start
        setSelected(new Set(pageRange(rows, start, next.rel)))
      }
    }
    let handled = true
    if (key === 'ArrowDown' && !mod) moveTo(i + 1)
    else if (key === 'ArrowUp' && !mod) moveTo(i - 1)
    else if (key === 'Home' && !mod) moveTo(0)
    else if (key === 'End' && !mod) moveTo(rows.length - 1)
    else if (key === 'ArrowRight' && !mod) {
      if (row.kind !== 'page') {
        if (!row.open) toggle(row.rel, true)
        else if (rows[i + 1] && rows[i + 1]!.depth > row.depth) focusRow(rows[i + 1]!.rel)
      }
    } else if (key === 'ArrowLeft' && !mod) {
      if (row.kind !== 'page' && row.open) toggle(row.rel, false)
      else {
        const p = parentIndex(i)
        if (p >= 0) focusRow(rows[p]!.rel)
      }
    } else if ((key === 'Enter' || key === ' ') && !mod) {
      if (row.kind === 'page') choosePage({ shiftKey: false, metaKey: false, ctrlKey: false }, row.rel)
      else toggle(row.rel)
    } else if (key === 'F2' && !mod) {
      if (row.kind === 'page') actions.current.onStartRename(row.rel)
      else actions.current.onRenameContainer(row.rel)
    } else if ((key === 'Delete' || key === 'Backspace') && !(mod && e.shiftKey)) {
      // With Ctrl or Cmd too (Cmd+Backspace deletes in the Finder): the page's selected objects never
      // hear it. Ctrl/Cmd+Shift+Backspace is left to Edit > Delete Selected Object.
      if (row.kind === 'page' && !e.altKey) actions.current.onDeletePages(selectedPages(row.page))
    } else if (key === 'ContextMenu' || (key === 'F10' && e.shiftKey)) {
      const r = target.getBoundingClientRect()
      if (row.kind === 'page') openPageMenu(r.left + 24, r.bottom, row.rel)
      else setContainerMenu({ x: r.left + 24, y: r.bottom, rel: row.rel })
    } else if (mod && !e.altKey && !e.shiftKey && (key === 'c' || key === 'x')) {
      if (row.kind === 'page') (key === 'c' ? actions.current.onCopyPages : actions.current.onCutPages)(selectedPages(row.page))
    } else if (mod && !e.altKey && !e.shiftKey && key === 'v') {
      // Pages copied after any objects paste into this row's section; otherwise the key goes on to
      // the page, which pastes the objects copied last (as from the usual page list).
      const into = row.kind === 'page' ? row.sectionRel : row.kind === 'section' ? row.rel : null
      handled = !!into && actions.current.onPasteKey(into)
    } else handled = false
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  const menuPage = menu ? pageOf(menu.rel) : undefined
  const menuNode = containerMenu ? findNode(tree.children, containerMenu.rel) : undefined
  const many = selected.size > 1
  const noun = templateMode ? 'templates' : 'pages'

  // The rows drawn: those in sight with a screenful above and below, plus the row in the Tab order
  // and the one being named, wherever they are (the keyboard and the name box must not lose them).
  const spare = Math.max(view.height, 400)
  const first = Math.max(0, Math.floor((view.top - spare) / ROW_HEIGHT))
  const last = Math.min(rows.length, Math.ceil((view.top + view.height + spare) / ROW_HEIGHT))
  const drawn: number[] = []
  for (let i = first; i < last; i++) drawn.push(i)
  for (const rel of [focusKey, renamingRel]) {
    const i = rel ? rowIndex.get(rel) : undefined
    if (i !== undefined && (i < first || i >= last) && !drawn.includes(i)) drawn.push(i)
  }
  const drawRow = (i: number): JSX.Element => {
    const r = rows[i]!
    const top = i * ROW_HEIGHT
    const focused = r.rel === focusKey
    if (r.kind === 'group') return <GroupRowView key={r.rel} rel={r.rel} top={top} name={r.name} depth={r.depth} posinset={r.posinset} setsize={r.setsize} open={r.open} count={r.count} inactive={r.inactive} holdsOpen={holding.has(r.rel)} focused={focused} h={h} />
    if (r.kind === 'section')
      return <SectionRowView key={r.rel} rel={r.rel} top={top} name={r.name} color={r.color} depth={r.depth} posinset={r.posinset} setsize={r.setsize} open={r.open} count={r.count} inactive={r.inactive} holdsOpen={holding.has(r.rel)} focused={focused} templateMode={templateMode} h={h} />
    if (r.rel === renamingRel)
      return <RenameRow key={r.rel} rel={r.rel} page={r.page} style={{ top, paddingLeft: pagePad(r.depth, r.sub) - 4 }} onCommit={(t) => actions.current.onRename(r.rel, t)} onCancel={() => actions.current.onCancelRename()} />
    const sel = selected.has(r.rel)
    const active = r.rel === activeRel
    return (
      <PageRowView
        key={r.rel}
        rel={r.rel}
        top={top}
        title={r.page.title}
        modified={r.page.modified}
        inactive={!!r.page.inactive}
        depth={r.depth}
        sub={r.sub}
        color={r.color}
        posinset={r.posinset}
        setsize={r.setsize}
        active={active}
        selected={sel}
        showSelected={sel && (many || !active)}
        cut={!!cutRels?.has(r.rel)}
        focused={focused}
        h={h}
      />
    )
  }
  return (
    <aside className="page-list page-tree">
      <div className="page-list-head">
        <span>{templateMode ? 'Sections and templates' : 'Sections and pages'}</span>
        <button type="button" className="icon tree-collapse" onClick={() => setOverrides(new Map())} title="Fold every section group and section">
          Collapse all
        </button>
      </div>
      <div className="page-list-body" role="tree" aria-label={`Sections and ${noun}`} aria-multiselectable="true" ref={bodyRef} onKeyDown={onKeyDown} onScroll={measure}>
        <div className="tree-rows" role="none" style={{ height: rows.length * ROW_HEIGHT }}>
          {drawn.map(drawRow)}
        </div>
        {rows.length === 0 && <p className="muted small pad">No sections yet. Use the + beside the section tabs to add one.</p>}
      </div>
      {addMenu && (
        <ContextMenu
          x={addMenu.x}
          y={addMenu.y}
          items={addMenuItems({
            templateMode,
            templates,
            copiedPageTitle,
            onAdd: () => actions.current.onAddPage(addMenu.sectionRel),
            onPastePage: () => actions.current.onPastePage(addMenu.sectionRel),
            onAddFromTemplate: (ref) => actions.current.onAddFromTemplate(ref, addMenu.sectionRel)
          })}
          onClose={() => setAddMenu(null)}
        />
      )}
      {menu && menuPage && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={pageMenuItems(selectedPages(menuPage), menuPage, templateMode, {
            onStartRename: (rel) => actions.current.onStartRename(rel),
            onHistory: (rel) => actions.current.onHistory(rel),
            onSetInactive: (pages, inactive) => actions.current.onSetInactive(pages, inactive),
            onCutPages: (pages) => actions.current.onCutPages(pages),
            onCopyPages: (pages) => actions.current.onCopyPages(pages),
            onSaveAsTemplate: (page) => actions.current.onSaveAsTemplate(page),
            onDeletePages: (pages) => actions.current.onDeletePages(pages)
          })}
          onClose={() => setMenu(null)}
        />
      )}
      {containerMenu && menuNode && (
        <ContextMenu
          x={containerMenu.x}
          y={containerMenu.y}
          items={containerMenuItems(menuNode, {
            templates,
            templateMode,
            onRename: (rel) => actions.current.onRenameContainer(rel),
            onMoveCopy: (node) => actions.current.onMoveCopy(node),
            onSetInactive: (node, inactive) => actions.current.onSetContainerInactive(node, inactive),
            onSetColor: (rel, c) => actions.current.onSetColor(rel, c),
            onSetDefaultTemplate: (rel, ref) => actions.current.onSetDefaultTemplate(rel, ref),
            onDelete: (node) => actions.current.onDeleteContainer(node)
          })}
          onClose={() => setContainerMenu(null)}
        />
      )}
    </aside>
  )
}

export const PageTree = memo(PageTreeView)
