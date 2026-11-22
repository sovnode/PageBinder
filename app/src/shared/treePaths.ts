/**
 * Paths in the notebook tree, as the window keeps them. A container's rel is its parent's rel plus
 * its folder name ('' is the notebook itself), and a page's rel is its section's rel plus the page
 * folder. When a section or group is renamed or moved, everything inside it keeps its folder names,
 * so every path beneath it changes by the same prefix. Kept here, free of the DOM, so the unit tests
 * can load it.
 */
import type { NotebookTree, PageRef, TreeChild } from './types'

/** The group (or '' for the notebook) that holds the section or group at `rel`. */
export function parentGroupRel(rel: string): string {
  const i = rel.lastIndexOf('/')
  return i < 0 ? '' : rel.slice(0, i)
}

/** The section a page belongs to, from the page's rel. */
export function sectionOfPage(pageRel: string): string {
  return parentGroupRel(pageRel)
}

/**
 * `rel` is the container itself or lies somewhere inside it. Folder names are compared whole, so
 * 'Doe, Janet' is not inside 'Doe, Jane'. Everything lies inside the notebook ('').
 */
export function isUnderRel(rel: string, container: string): boolean {
  return container === '' || rel === container || rel.startsWith(`${container}/`)
}

/**
 * Where `rel` is after the section or group at `from` became `to` (renamed or moved): `rel` itself
 * when it lies outside it. The notebook itself ('') never moves.
 */
export function remapRelPrefix(rel: string, from: string, to: string): string {
  if (!from || from === to) return rel
  if (rel === from) return to
  return rel.startsWith(`${from}/`) ? `${to}${rel.slice(from.length)}` : rel
}

/**
 * Pages grouped by their own section, each group in the order given, the sections in the order
 * they first appear. Each section's marks are kept in its own section.json.
 */
export function pagesBySection<T extends Pick<PageRef, 'relPath'>>(pages: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const p of pages) {
    const sec = sectionOfPage(p.relPath)
    const list = out.get(sec)
    if (list) list.push(p)
    else out.set(sec, [p])
  }
  return out
}

/** What the window shows: the breadcrumb level, the open section's tab, and the open page. */
export interface NavigationPaths {
  groupRel: string
  sectionRel: string | null
  pageRel: string | null
}

/**
 * Where the window is after the section or group at `from` became `to`. The open section and page
 * follow it when they were inside it, and the breadcrumb stays on the open section's group; a
 * breadcrumb level inside it (with no section open there) follows it too.
 */
export function moveNavigation(nav: NavigationPaths, from: string, to: string): NavigationPaths {
  const sectionRel = nav.sectionRel === null ? null : remapRelPrefix(nav.sectionRel, from, to)
  const pageRel = nav.pageRel === null ? null : remapRelPrefix(nav.pageRel, from, to)
  const groupRel = sectionRel !== null && sectionRel !== nav.sectionRel ? parentGroupRel(sectionRel) : remapRelPrefix(nav.groupRel, from, to)
  return { groupRel, sectionRel, pageRel }
}

/**
 * A copy of `node` and everything in it, with every path moved from `from` to `to`. IDs that are
 * paths (the index gives a section or group its rel as its ID, and a damaged page 'folder:<rel>')
 * move with them; other IDs stay. With `pages: false` the sections are left with no pages.
 */
export function moveTreeChild(node: TreeChild, from: string, to: string, opts: { pages?: boolean } = {}): TreeChild {
  const fix = (rel: string): string => remapRelPrefix(rel, from, to)
  const id = node.id === node.relPath ? fix(node.id) : node.id
  if (node.kind === 'group') return { ...node, id, relPath: fix(node.relPath), children: node.children.map((c) => moveTreeChild(c, from, to, opts)) }
  const pages =
    opts.pages === false
      ? []
      : node.pages.map((p) => {
          const relPath = fix(p.relPath)
          return { ...p, relPath, id: p.id === `folder:${p.relPath}` ? `folder:${relPath}` : p.id }
        })
  return { ...node, id, relPath: fix(node.relPath), pages }
}

/**
 * Straight after a section or group is renamed, moved, or copied, the main process's reply lists it
 * without its contents (a section without its pages, a group without its sections and groups) until
 * the background folder check finishes and sends tree:changed. Fill them in from the container as it
 * was before (`before`), with every path moved to `to`. Whatever the reply already lists is kept as
 * it is, so a complete tree comes back unchanged (the same object). A copy's pages have new IDs that
 * only the folder check knows, so for a copy pass `pages: false`: its sections and groups are shown
 * at once and its pages arrive with tree:changed.
 */
export function withMovedContents(tree: NotebookTree, before: TreeChild, to: string, opts: { pages?: boolean } = {}): NotebookTree {
  const moved = moveTreeChild(before, before.relPath, to, opts)
  const fill = (have: TreeChild, from: TreeChild): TreeChild => {
    if (have.kind === 'section') return from.kind === 'section' && !have.pages.length && from.pages.length ? { ...have, pages: from.pages } : have
    if (from.kind !== 'group') return have
    if (!have.children.length) return from.children.length ? { ...have, children: from.children } : have
    let changed = false
    const children = have.children.map((c) => {
      const match = from.children.find((f) => f.relPath === c.relPath)
      const next = match ? fill(c, match) : c
      if (next !== c) changed = true
      return next
    })
    return changed ? { ...have, children } : have
  }
  const walk = (children: TreeChild[]): TreeChild[] => {
    let changed = false
    const next = children.map((c) => {
      let out: TreeChild = c
      if (c.relPath === to) out = fill(c, moved)
      else if (c.kind === 'group' && isUnderRel(to, c.relPath)) {
        const inner = walk(c.children)
        if (inner !== c.children) out = { ...c, children: inner }
      }
      if (out !== c) changed = true
      return out
    })
    return changed ? next : children
  }
  const children = walk(tree.children)
  return children === tree.children ? tree : { ...tree, children }
}
