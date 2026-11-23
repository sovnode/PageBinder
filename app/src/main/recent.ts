import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile } from './storage/atomic'
import { cleanLastPages, prunedLastPages, sameLastPages, withLastPage } from '../shared/lastPages'

export interface RecentNotebook {
  root: string
  name: string
  opened: string
  /** The page last opened in this notebook, relative to its folder, for reopening there. */
  lastPage?: string
  /**
   * The page last opened in each section, by permanent section ID to permanent page ID, so a section
   * opens on it (see shared/lastPages.ts). Optional: lists written before 1.2.6 lack it.
   */
  lastPages?: Record<string, string>
}

function recentPath(): string {
  return join(app.getPath('userData'), 'recent-notebooks.json')
}

export async function readRecent(): Promise<RecentNotebook[]> {
  try {
    const list = JSON.parse(await fs.readFile(recentPath(), 'utf8')) as RecentNotebook[]
    if (!Array.isArray(list)) return []
    // Notebooks whose folder no longer exists are dropped from the list.
    const alive: RecentNotebook[] = []
    for (const r of list) {
      try {
        await fs.access(join(r.root, 'notebook.json'))
        alive.push(r)
      } catch {
        /* gone */
      }
    }
    return alive
  } catch {
    return []
  }
}

// Writes to the list run one at a time, so a quick run of page changes never loses one.
let queue: Promise<void> = Promise.resolve()
let pending = 0

/** Run `work` after every write to the list queued before it; its result or error goes to the caller. */
function enqueue<T>(work: () => Promise<T>): Promise<T> {
  pending += 1
  const run = queue.then(work)
  queue = run
    .then(
      () => undefined,
      () => undefined
    )
    .finally(() => {
      pending -= 1
    })
  return run
}

/** Writes to the list still under way; quitting waits for them (see index.ts). */
export function recentWritesPending(): boolean {
  return pending > 0
}

export function whenRecentWritten(): Promise<void> {
  return queue
}

/** Put a notebook at the top of the list. What is remembered for it (its last pages) is kept. */
export function rememberRecent(root: string, name: string): Promise<void> {
  return enqueue(async () => {
    const all = await readRecent()
    const previous = all.find((r) => r.root === root)
    const list = all.filter((r) => r.root !== root)
    const lastPages = cleanLastPages(previous?.lastPages)
    list.unshift({ root, name, opened: new Date().toISOString(), ...(previous?.lastPage ? { lastPage: previous.lastPage } : {}), ...(Object.keys(lastPages).length ? { lastPages } : {}) })
    await fs.mkdir(app.getPath('userData'), { recursive: true })
    await atomicWriteFile(recentPath(), JSON.stringify(list.slice(0, 10), null, 2))
  })
}

/**
 * Remember the page last opened in a notebook (kept in the app's settings, never in the notebook).
 * Runs in the background: opening a page never waits for it.
 */
export function rememberLastPage(root: string, rel: string): void {
  void enqueue(async () => {
    const list = await readRecent()
    const entry = list.find((r) => r.root === root)
    if (!entry || entry.lastPage === rel) return
    entry.lastPage = rel
    await atomicWriteFile(recentPath(), JSON.stringify(list, null, 2))
  }).catch(() => undefined)
}

/**
 * Remember the page last opened in one of a notebook's sections, by their permanent IDs. The
 * section's ID is still being read when this is called (`sectionId`): the write is queued at once, so
 * writes keep the order the pages were opened in. `live`, when given, holds the notebook's sections
 * (those found when it was opened): the section written is added to it, so one made since then stays,
 * and any other section not in it no longer exists and is dropped. Only a notebook in the list is
 * remembered (the Templates notebook is not in it). Runs in the background, like rememberLastPage.
 */
export function rememberSectionPage(root: string, sectionId: Promise<string | null>, pageId: string, live?: Set<string> | null): void {
  // Handled at once: a section that cannot be read is never left an unhandled failure while earlier writes run.
  const reading = sectionId.catch(() => null)
  void enqueue(async () => {
    const id = await reading
    if (!id) return
    live?.add(id)
    const list = await readRecent()
    const entry = list.find((r) => r.root === root)
    if (!entry) return
    const before = cleanLastPages(entry.lastPages)
    const next = withLastPage(before, id, pageId, live)
    if (sameLastPages(before, next)) return
    entry.lastPages = next
    await atomicWriteFile(recentPath(), JSON.stringify(list, null, 2))
  }).catch(() => undefined)
}

/** Forget the pages remembered for sections that are no longer in the notebook (`live`: those that are). */
export function pruneSectionPages(root: string, live: ReadonlySet<string>): void {
  void enqueue(async () => {
    const list = await readRecent()
    const entry = list.find((r) => r.root === root)
    if (!entry?.lastPages) return
    const next = prunedLastPages(cleanLastPages(entry.lastPages), live)
    if (JSON.stringify(entry.lastPages) === JSON.stringify(next)) return
    if (Object.keys(next).length) entry.lastPages = next
    else delete entry.lastPages
    await atomicWriteFile(recentPath(), JSON.stringify(list, null, 2))
  }).catch(() => undefined)
}

/** The page last opened in a notebook, if remembered. */
export async function lastPageOf(root: string): Promise<string | null> {
  return (await readRecent()).find((r) => r.root === root)?.lastPage ?? null
}

/** The page last opened in each section of a notebook (by permanent IDs), after any writes under way. */
export async function lastPagesOf(root: string): Promise<Record<string, string>> {
  await queue
  return cleanLastPages((await readRecent()).find((r) => r.root === root)?.lastPages)
}

export function forgetRecent(root: string): Promise<void> {
  return enqueue(async () => {
    const list = (await readRecent()).filter((r) => r.root !== root)
    await atomicWriteFile(recentPath(), JSON.stringify(list, null, 2))
  })
}
