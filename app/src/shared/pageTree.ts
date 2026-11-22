/**
 * The page list with the section groups in it (View > Show Groups in Page List): the whole notebook
 * as one folding list. Groups and sections are rows that fold and unfold; a section's pages follow
 * its heading. Which rows are open is kept per notebook on this computer, as the changes from the
 * starting state (see defaultOpen), never in the notebook. Kept here, free of the DOM, so the unit
 * tests can load it; the page list itself is components/PageTree.tsx.
 */
import type { NotebookTree, PageRef, TreeChild } from './types'
import { remapRelPrefix } from './treePaths'

interface RowBase {
  /** The row's rel: a container's or a page's path (they never coincide). */
  rel: string
  /** 0 for the notebook's own sections and groups, one more for each group they lie in. */
  depth: number
  /** Place among the rows that share its parent, from 1, and how many share it (ARIA). */
  posinset: number
  setsize: number
}

export interface GroupRow extends RowBase {
  kind: 'group'
  name: string
  inactive: boolean
  /** Pages in every section inside it, at any depth. */
  count: number
  open: boolean
}

export interface SectionRow extends RowBase {
  kind: 'section'
  name: string
  color: string
  inactive: boolean
  count: number
  open: boolean
}

export interface PageRow extends RowBase {
  kind: 'page'
  sectionRel: string
  /** The section's colour, for the open page's left border. */
  color: string
  page: PageRef
  /** A sub-page of a page in the same section, indented as in the page list. */
  sub: boolean
}

export type TreeRow = GroupRow | SectionRow | PageRow

/**
 * Whether a section or group starts open in a notebook seen for the first time: groups start closed,
 * so a notebook of hundreds of groups starts as a short list; a section inside a group starts open,
 * so unfolding a group shows its pages at once; the notebook's own sections start closed, like groups.
 */
export function defaultOpen(kind: TreeChild['kind'], rel: string): boolean {
  return kind === 'section' && rel.includes('/')
}

/** Changes from the starting state: rel => open (true) or closed (false). */
export type OpenOverrides = ReadonlyMap<string, boolean>

export function isOpen(overrides: OpenOverrides, kind: TreeChild['kind'], rel: string): boolean {
  return overrides.get(rel) ?? defaultOpen(kind, rel)
}

/** The overrides with `rel` open or closed; a state equal to the starting one is left out. */
export function withOpen(overrides: OpenOverrides, kind: TreeChild['kind'], rel: string, open: boolean): Map<string, boolean> {
  const next = new Map(overrides)
  if (open === defaultOpen(kind, rel)) next.delete(rel)
  else next.set(rel, open)
  return next
}

/** Pages in every section of the containers given, at any depth. */
export function countPages(children: readonly TreeChild[]): number {
  let n = 0
  for (const c of children) n += c.kind === 'section' ? c.pages.length : countPages(c.children)
  return n
}

/**
 * The rows to show, in the tree's own order (A to Z with inactive ones last, as the tabs and the page
 * list show them): every section and group of the notebook, and the pages of each open section, at
 * any depth; nothing inside a closed one.
 */
export function flattenTree(children: readonly TreeChild[], overrides: OpenOverrides): TreeRow[] {
  const rows: TreeRow[] = []
  const walk = (list: readonly TreeChild[], depth: number): number => {
    let total = 0
    list.forEach((c, i) => {
      const open = isOpen(overrides, c.kind, c.relPath)
      if (c.kind === 'group') {
        const row: GroupRow = { kind: 'group', rel: c.relPath, depth, posinset: i + 1, setsize: list.length, name: c.name, inactive: !!c.inactive, count: 0, open }
        rows.push(row)
        row.count = open ? walk(c.children, depth + 1) : countPages(c.children)
        total += row.count
        return
      }
      rows.push({ kind: 'section', rel: c.relPath, depth, posinset: i + 1, setsize: list.length, name: c.name, color: c.color, inactive: !!c.inactive, count: c.pages.length, open })
      total += c.pages.length
      if (!open) return
      const ids = new Set(c.pages.map((p) => p.id))
      c.pages.forEach((p, j) => {
        rows.push({ kind: 'page', rel: p.relPath, depth: depth + 1, posinset: j + 1, setsize: c.pages.length, sectionRel: c.relPath, color: c.color, page: p, sub: !!p.parentPageId && ids.has(p.parentPageId) })
      })
    })
    return total
  }
  walk(children, 0)
  return rows
}

/** The sections and groups that hold `rel` (a page's or a container's), outermost first. */
export function ancestorsOf(rel: string): string[] {
  const parts = rel.split('/')
  const out: string[] = []
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join('/'))
  return out
}

/** Every section and group in the notebook, by rel. */
export function containerKinds(children: readonly TreeChild[], into = new Map<string, TreeChild['kind']>()): Map<string, TreeChild['kind']> {
  for (const c of children) {
    into.set(c.relPath, c.kind)
    if (c.kind === 'group') containerKinds(c.children, into)
  }
  return into
}

/** The overrides with the ancestors of `rel` (a page) open: the open page is in view. Unchanged when they already are. */
export function openAncestors(overrides: OpenOverrides, children: readonly TreeChild[], rel: string): OpenOverrides {
  const kinds = containerKinds(children)
  let next: Map<string, boolean> | null = null
  for (const a of ancestorsOf(rel)) {
    const kind = kinds.get(a)
    if (!kind || isOpen(next ?? overrides, kind, a)) continue
    next = withOpen(next ?? overrides, kind, a, true)
  }
  return next ?? overrides
}

/** The overrides with only the sections and groups the notebook still has (pruned when it opens). */
export function pruneOverrides(overrides: OpenOverrides, tree: Pick<NotebookTree, 'children'>): Map<string, boolean> {
  const kinds = containerKinds(tree.children)
  const next = new Map<string, boolean>()
  for (const [rel, open] of overrides) {
    const kind = kinds.get(rel)
    if (kind && open !== defaultOpen(kind, rel)) next.set(rel, open)
  }
  return next
}

/**
 * The overrides after the section or group at `from` became `to` (renamed or moved): its own state
 * and the states of everything inside it go with it. Unchanged (the same map) when nothing moves.
 */
export function remapOverrides(overrides: OpenOverrides, from: string, to: string): OpenOverrides {
  if (!from || from === to) return overrides
  let moved = false
  const next = new Map<string, boolean>()
  for (const [rel, open] of overrides) {
    const now = remapRelPrefix(rel, from, to)
    if (now !== rel) moved = true
    next.set(now, open)
  }
  return moved ? next : overrides
}

/** Overrides as stored: { open: [...], closed: [...] }. */
export function serializeOverrides(overrides: OpenOverrides): string {
  const open: string[] = []
  const closed: string[] = []
  for (const [rel, on] of overrides) (on ? open : closed).push(rel)
  return JSON.stringify({ open, closed })
}

/** Stored overrides read back; anything damaged or unexpected is left out. */
export function parseOverrides(text: string | null | undefined): Map<string, boolean> {
  const out = new Map<string, boolean>()
  if (!text) return out
  try {
    const value = JSON.parse(text) as unknown
    if (!value || typeof value !== 'object') return out
    const { open, closed } = value as { open?: unknown; closed?: unknown }
    if (Array.isArray(closed)) for (const r of closed) if (typeof r === 'string' && r) out.set(r, false)
    if (Array.isArray(open)) for (const r of open) if (typeof r === 'string' && r) out.set(r, true)
  } catch {
    /* damaged: the starting state */
  }
  return out
}

/** The localStorage key for a notebook's open and closed rows. */
export function pageTreeStorageKey(notebookId: string): string {
  return `pagebinder.pageTree.${notebookId}`
}

/**
 * The page rows from the one at `from` to the one at `to` (either order), as shown: a Shift-click
 * selects them, across sections too. Empty when either is not shown.
 */
export function pageRange(rows: readonly TreeRow[], from: string, to: string): string[] {
  const pages = rows.filter((r): r is PageRow => r.kind === 'page')
  const a = pages.findIndex((r) => r.rel === from)
  const b = pages.findIndex((r) => r.rel === to)
  if (a < 0 || b < 0) return []
  const [lo, hi] = a < b ? [a, b] : [b, a]
  return pages.slice(lo, hi + 1).map((r) => r.rel)
}
