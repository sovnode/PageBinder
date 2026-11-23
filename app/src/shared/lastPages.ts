/**
 * The page last opened in each section, so that opening a section goes back to it. It is kept on
 * this computer (recent-notebooks.json, beside the notebook's last page), never in the notebook,
 * by the section's and page's permanent IDs: renaming or moving a page, section, or group keeps it.
 * The window holds the same map by section path for the notebook it shows (the tree it is given
 * names a section by its path, not by its permanent ID). Kept here, free of the DOM and of Node, so
 * the unit tests can load it.
 */
import type { PageRef } from './types'
import { remapRelPrefix } from './treePaths'

/** At most this many sections are remembered per notebook; those opened longest ago go first. */
export const LAST_PAGES_CAP = 2000

/** The map as read from the settings file: text keys with text values only, anything else dropped. */
export function cleanLastPages(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((e): e is [string, string] => !!e[0] && typeof e[1] === 'string' && !!e[1]))
}

/** The last `cap` entries (the ones written most recently come last). */
function capped(entries: [string, string][], cap: number): Record<string, string> {
  return Object.fromEntries(entries.slice(Math.max(0, entries.length - Math.max(1, cap))))
}

/**
 * The map with `pageId` as the page last opened in `sectionId`, moved to the end as the most recent.
 * With `live`, sections not in it are dropped (they no longer exist); the one written always stays.
 * At most `cap` sections are kept, the most recent.
 */
export function withLastPage(map: Record<string, string>, sectionId: string, pageId: string, live?: ReadonlySet<string> | null, cap = LAST_PAGES_CAP): Record<string, string> {
  const entries = Object.entries(map).filter(([k]) => k !== sectionId && (!live || live.has(k)))
  entries.push([sectionId, pageId])
  return capped(entries, cap)
}

/** The map less the sections not in `live`, with at most `cap` sections (the most recent). */
export function prunedLastPages(map: Record<string, string>, live: ReadonlySet<string>, cap = LAST_PAGES_CAP): Record<string, string> {
  return capped(
    Object.entries(map).filter(([k]) => live.has(k)),
    cap
  )
}

/** The same sections and pages, in the same order. */
export function sameLastPages(a: Record<string, string>, b: Record<string, string>): boolean {
  return JSON.stringify(Object.entries(a)) === JSON.stringify(Object.entries(b))
}

/**
 * The stored map (by permanent section ID) by section path, for the window. `sections` gives each
 * section's path and permanent ID; a section with no page remembered is left out.
 */
export function lastPagesByPath(stored: Record<string, string>, sections: Iterable<readonly [string, string]>): Record<string, string> {
  const out: [string, string][] = []
  for (const [rel, id] of sections) {
    if (Object.prototype.hasOwnProperty.call(stored, id)) out.push([rel, stored[id]!])
  }
  return Object.fromEntries(out)
}

/**
 * The page to open in a section: the one last opened there, while it is still in the section;
 * otherwise the section's first page, as before; null for an empty section or none.
 */
export function pageToOpen(pages: readonly Pick<PageRef, 'id' | 'relPath'>[] | undefined, lastPageId: string | undefined): string | null {
  if (!pages?.length) return null
  const last = lastPageId === undefined ? undefined : pages.find((p) => p.id === lastPageId)
  return (last ?? pages[0]!).relPath
}

/**
 * The window's map (section path to page ID) after the section or group at `from` was renamed or
 * moved to `to`: the sections inside it move with it, and replace whatever was remembered at their
 * new paths.
 */
export function remapLastPages(map: ReadonlyMap<string, string>, from: string, to: string): Map<string, string> {
  if (!from || from === to) return new Map(map)
  const out = new Map<string, string>()
  const moved: [string, string][] = []
  for (const [rel, id] of map) {
    const now = remapRelPrefix(rel, from, to)
    if (now === rel) out.set(rel, id)
    else moved.push([now, id])
  }
  for (const [rel, id] of moved) out.set(rel, id)
  return out
}
