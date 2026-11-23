import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { cleanLastPages, lastPagesByPath, LAST_PAGES_CAP, pageToOpen, prunedLastPages, remapLastPages, sameLastPages, withLastPage } from '../src/shared/lastPages'
import { createNotebook } from '../src/main/storage/notebook'
import { createGroup, createSection, renameContainer, sectionIdAt, sectionIdsByRel } from '../src/main/storage/section'
import { createPage } from '../src/main/storage/page'
import { tempDir, removeDir } from './helpers'

const pages = (...names: string[]): { id: string; relPath: string }[] => names.map((n) => ({ id: `id-${n}`, relPath: `Notes/${n}.page` }))

describe('the page a section opens on', () => {
  it('is the page last opened there while it is still in the section, else the first page', () => {
    const three = pages('One', 'Two', 'Three')
    expect(pageToOpen(three, 'id-Three')).toBe('Notes/Three.page')
    expect(pageToOpen(three, 'id-Two')).toBe('Notes/Two.page')
    // Nothing remembered, or a page that has gone (moved out or deleted): the first page, as before.
    expect(pageToOpen(three, undefined)).toBe('Notes/One.page')
    expect(pageToOpen(three, 'id-Gone')).toBe('Notes/One.page')
    // A page renamed keeps its ID, so it is still found under its new folder.
    expect(pageToOpen([...pages('One', 'Two'), { id: 'id-Three', relPath: 'Notes/Third.page' }], 'id-Three')).toBe('Notes/Third.page')
  })

  it('is no page for an empty section or none', () => {
    expect(pageToOpen([], 'id-One')).toBeNull()
    expect(pageToOpen(undefined, 'id-One')).toBeNull()
  })
})

describe('the map kept on this computer', () => {
  it('keeps only text keys with text values from the file', () => {
    expect(cleanLastPages({ a: 'p1', b: 2, c: null, d: '', '': 'p2', e: ['x'], f: 'p3' })).toEqual({ a: 'p1', f: 'p3' })
    for (const junk of [null, undefined, 'text', 42, ['a', 'b'], true]) expect(cleanLastPages(junk)).toEqual({})
  })

  it('puts the page written last at the end, replacing what the section had', () => {
    const one = withLastPage({}, 's1', 'p1')
    expect(one).toEqual({ s1: 'p1' })
    const two = withLastPage(one, 's2', 'p2')
    expect(Object.entries(two)).toEqual([
      ['s1', 'p1'],
      ['s2', 'p2']
    ])
    // Opening another page in the first section makes it the most recent.
    expect(Object.entries(withLastPage(two, 's1', 'p9'))).toEqual([
      ['s2', 'p2'],
      ['s1', 'p9']
    ])
  })

  it('drops sections that no longer exist, never the one being written', () => {
    const map = { s1: 'p1', gone: 'p2', s3: 'p3' }
    expect(withLastPage(map, 'new', 'p4', new Set(['s1', 's3']))).toEqual({ s1: 'p1', s3: 'p3', new: 'p4' })
    // Without the notebook's sections at hand, nothing is dropped.
    expect(withLastPage(map, 's1', 'p5', null)).toEqual({ gone: 'p2', s3: 'p3', s1: 'p5' })
    expect(prunedLastPages(map, new Set(['s3']))).toEqual({ s3: 'p3' })
    expect(prunedLastPages(map, new Set())).toEqual({})
  })

  it('keeps at most the cap, dropping the sections opened longest ago', () => {
    let map: Record<string, string> = {}
    for (let i = 1; i <= 5; i++) map = withLastPage(map, `s${i}`, `p${i}`, null, 3)
    expect(Object.keys(map)).toEqual(['s3', 's4', 's5'])
    expect(Object.keys(prunedLastPages({ a: '1', b: '2', c: '3', d: '4' }, new Set(['a', 'b', 'c', 'd']), 2))).toEqual(['c', 'd'])
    expect(LAST_PAGES_CAP).toBe(2000)
    let big: Record<string, string> = {}
    for (let i = 0; i < LAST_PAGES_CAP + 50; i++) big = withLastPage(big, `s${i}`, 'p')
    expect(Object.keys(big).length).toBe(LAST_PAGES_CAP)
    expect(big['s0']).toBeUndefined()
    expect(big[`s${LAST_PAGES_CAP + 49}`]).toBe('p')
  })

  it('tells whether anything changed, order included', () => {
    expect(sameLastPages({ a: '1', b: '2' }, { a: '1', b: '2' })).toBe(true)
    expect(sameLastPages({ a: '1', b: '2' }, { b: '2', a: '1' })).toBe(false)
    expect(sameLastPages({ a: '1' }, { a: '2' })).toBe(false)
  })
})

describe('the map in the window, by section path', () => {
  it('is the stored map with each section ID read as the section’s path', () => {
    const stored = { idA: 'pA', idB: 'pB', idGone: 'pX' }
    const sections: [string, string][] = [
      ['Notes', 'idA'],
      ['Clients/Rex', 'idB'],
      ['Empty', 'idC'],
      // A section folder copied outside PageBinder has the same ID: both paths get its page, which
      // opens only where the page actually is.
      ['Notes copy', 'idA']
    ]
    expect(lastPagesByPath(stored, sections)).toEqual({ Notes: 'pA', 'Clients/Rex': 'pB', 'Notes copy': 'pA' })
    // An ID that is also a property of every object is not taken for a stored one.
    expect(lastPagesByPath({ idA: 'pA' }, [['x', 'toString'], ['y', 'constructor']])).toEqual({})
  })

  it('follows a section or group renamed or moved, by whole folder names', () => {
    const map = new Map([
      ['Clients/Doe, Jane/Rex', 'p1'],
      ['Clients/Doe, Janet/Tom', 'p2'],
      ['Notes', 'p3']
    ])
    expect([...remapLastPages(map, 'Clients/Doe, Jane', 'Clients/Doe, Jane B')]).toEqual([
      ['Clients/Doe, Janet/Tom', 'p2'],
      ['Notes', 'p3'],
      ['Clients/Doe, Jane B/Rex', 'p1']
    ])
    expect(Object.fromEntries(remapLastPages(map, 'Notes', 'Archive/Notes'))).toEqual({ 'Clients/Doe, Jane/Rex': 'p1', 'Clients/Doe, Janet/Tom': 'p2', 'Archive/Notes': 'p3' })
    // What moved replaces what an older section at that path had.
    expect(Object.fromEntries(remapLastPages(new Map([['Old', 'p0'], ['Notes', 'p3']]), 'Notes', 'Old'))).toEqual({ Old: 'p3' })
    // The notebook itself never moves; a move to the same place changes nothing.
    expect([...remapLastPages(map, '', 'Elsewhere')]).toEqual([...map])
    expect([...remapLastPages(map, 'Notes', 'Notes')]).toEqual([...map])
  })
})

describe('section IDs from the notebook folder', () => {
  let dir: string
  beforeEach(async () => {
    dir = await tempDir()
  })
  afterEach(async () => {
    await removeDir(dir)
  })

  it('lists every section, inside groups too, by path with its permanent ID, and keeps the ID through a rename', async () => {
    const root = await createNotebook(dir, 'Last pages')
    const notes = await createSection(root, '', 'Notes')
    await createPage(root, notes, 'A page')
    const clients = await createGroup(root, '', 'Clients')
    const jane = await createGroup(root, clients, 'Doe, Jane')
    const rex = await createSection(root, jane, 'Rex')
    await createSection(root, clients, 'Billing')
    // Not sections: the old template folder of earlier versions, hidden folders, an empty folder.
    await fs.mkdir(join(root, 'templates', 'Old'), { recursive: true })
    await fs.writeFile(join(root, 'templates', 'Old', 'section.json'), JSON.stringify({ id: 'old' }))
    await fs.mkdir(join(root, '.recycle', 'Gone'), { recursive: true })
    await fs.writeFile(join(root, '.recycle', 'Gone', 'section.json'), JSON.stringify({ id: 'gone' }))
    await fs.mkdir(join(root, 'Loose folder'))
    const idOf = async (rel: string): Promise<string> => (JSON.parse(await fs.readFile(join(root, rel, 'section.json'), 'utf8')) as { id: string }).id

    const found = await sectionIdsByRel(root)
    expect(found.complete).toBe(true)
    expect(Object.fromEntries(found.ids)).toEqual({ Notes: await idOf(notes), 'Clients/Doe, Jane/Rex': await idOf(rex), 'Clients/Billing': await idOf('Clients/Billing') })
    expect(await sectionIdAt(root, rex)).toBe(await idOf(rex))
    expect(await sectionIdAt(root, 'No such section')).toBeNull()

    const renamed = await renameContainer(root, jane, 'Doe, Jane B')
    const after = await sectionIdsByRel(root)
    expect(after.ids.get(`${renamed}/Rex`)).toBe(found.ids.get(rex))
    expect(after.ids.has(rex)).toBe(false)
  })

  it('says when a section’s file is there but cannot be read', async () => {
    const root = await createNotebook(dir, 'Damaged')
    await createSection(root, '', 'Fine')
    const bad = await createSection(root, '', 'Damaged')
    await fs.writeFile(join(root, bad, 'section.json'), '{ not json')
    const found = await sectionIdsByRel(root)
    expect(found.complete).toBe(false)
    expect([...found.ids.keys()]).toEqual(['Fine'])
  })
})
