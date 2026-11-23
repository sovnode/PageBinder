import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tempDir, removeDir } from './helpers'

// recent.ts keeps its list in the app's settings folder: here, a folder of the test's own.
const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { getPath: () => paths.userData } }))

import { lastPagesOf, pruneSectionPages, readRecent, recentWritesPending, rememberLastPage, rememberRecent, rememberSectionPage, whenRecentWritten } from '../src/main/recent'

let dir: string
let nb: string
let other: string
const file = (): string => join(paths.userData, 'recent-notebooks.json')
const stored = async (): Promise<{ root: string; lastPage?: string; lastPages?: Record<string, string> }[]> => JSON.parse(await fs.readFile(file(), 'utf8')) as { root: string; lastPage?: string; lastPages?: Record<string, string> }[]
const later = <T>(value: T, ms: number): Promise<T> => new Promise((r) => setTimeout(() => r(value), ms))

beforeEach(async () => {
  dir = await tempDir()
  paths.userData = join(dir, 'settings')
  nb = join(dir, 'Farm')
  other = join(dir, 'Other')
  for (const root of [nb, other]) {
    await fs.mkdir(root, { recursive: true })
    await fs.writeFile(join(root, 'notebook.json'), '{}')
  }
})
afterEach(async () => {
  await whenRecentWritten()
  await removeDir(dir)
})

describe('the page last opened in each section, kept in recent-notebooks.json', () => {
  it('is kept by permanent IDs, in the order the pages were opened, and survives reopening the notebook', async () => {
    await rememberRecent(nb, 'Farm')
    // The first section's ID is read more slowly than the second's: the writes still keep their order.
    rememberSectionPage(nb, later('s1', 60), 'p1')
    rememberSectionPage(nb, Promise.resolve('s2'), 'p2')
    rememberSectionPage(nb, Promise.resolve('s1'), 'p3')
    expect(recentWritesPending()).toBe(true)
    await whenRecentWritten()
    expect(recentWritesPending()).toBe(false)
    expect(Object.entries((await stored())[0]!.lastPages!)).toEqual([
      ['s2', 'p2'],
      ['s1', 'p3']
    ])
    // Reopening the notebook (it goes to the top of the list) keeps its last page and its sections' pages.
    rememberLastPage(nb, 'One/A.page')
    await rememberRecent(other, 'Other')
    await rememberRecent(nb, 'Farm')
    const list = await stored()
    expect(list.map((r) => r.root)).toEqual([nb, other])
    expect(list[0]!.lastPage).toBe('One/A.page')
    expect(list[0]!.lastPages).toEqual({ s2: 'p2', s1: 'p3' })
    expect(list[1]!.lastPages).toBeUndefined()
    expect(await lastPagesOf(nb)).toEqual({ s2: 'p2', s1: 'p3' })
  })

  it('reads a list written before 1.2.6, and one damaged by hand, as having none', async () => {
    await fs.mkdir(paths.userData, { recursive: true })
    await fs.writeFile(file(), JSON.stringify([{ root: nb, name: 'Farm', opened: '2026-11-01T00:00:00.000Z', lastPage: 'One/A.page' }, { root: other, name: 'Other', opened: '2026-11-01T00:00:00.000Z', lastPages: ['junk'] }]))
    expect(await lastPagesOf(nb)).toEqual({})
    expect(await lastPagesOf(other)).toEqual({})
    await rememberRecent(other, 'Other')
    expect((await stored()).find((r) => r.root === other)!.lastPages).toBeUndefined()
    rememberSectionPage(nb, Promise.resolve('s1'), 'p1')
    await whenRecentWritten()
    expect((await readRecent()).find((r) => r.root === nb)).toMatchObject({ lastPage: 'One/A.page', lastPages: { s1: 'p1' } })
  })

  it('keeps nothing for a notebook not in the list (the Templates notebook), or when a section cannot be read', async () => {
    await rememberRecent(nb, 'Farm')
    const before = await fs.readFile(file(), 'utf8')
    rememberSectionPage(join(dir, 'Templates notebook'), Promise.resolve('t1'), 'tp1')
    rememberSectionPage(nb, Promise.resolve(null), 'p1')
    rememberSectionPage(nb, Promise.reject(new Error('unreadable')), 'p2')
    await whenRecentWritten()
    expect(await fs.readFile(file(), 'utf8')).toBe(before)
    // The queue goes on after a failed write.
    rememberSectionPage(nb, Promise.resolve('s1'), 'p3')
    await whenRecentWritten()
    expect((await stored())[0]!.lastPages).toEqual({ s1: 'p3' })
  })

  it('forgets sections that no longer exist, and keeps a section made since the notebook opened', async () => {
    await rememberRecent(nb, 'Farm')
    for (const s of ['s1', 's2', 's3']) rememberSectionPage(nb, Promise.resolve(s), `p-${s}`)
    await whenRecentWritten()
    // The notebook's sections when it was opened: s2 has been deleted since.
    const live = new Set(['s1', 's3'])
    rememberSectionPage(nb, Promise.resolve('new'), 'p-new', live)
    rememberSectionPage(nb, Promise.resolve('s1'), 'p-s1b', live)
    await whenRecentWritten()
    expect((await stored())[0]!.lastPages).toEqual({ s3: 'p-s3', new: 'p-new', s1: 'p-s1b' })
    expect(live.has('new')).toBe(true)
    // Pruned when the notebook is opened: here every section has gone, and the field with them.
    pruneSectionPages(nb, new Set(['s3']))
    await whenRecentWritten()
    expect((await stored())[0]!.lastPages).toEqual({ s3: 'p-s3' })
    pruneSectionPages(nb, new Set())
    await whenRecentWritten()
    expect('lastPages' in (await stored())[0]!).toBe(false)
  })
})
