import { describe, it, expect } from 'vitest'
import {
  ancestorsOf,
  countPages,
  defaultOpen,
  flattenTree,
  isOpen,
  openAncestors,
  pageRange,
  pageTreeStorageKey,
  parseOverrides,
  pruneOverrides,
  remapOverrides,
  serializeOverrides,
  withOpen
} from '../src/shared/pageTree'
import type { GroupNode, PageRef, SectionNode, TreeChild } from '../src/shared/types'

const ref = (relPath: string, extra: Partial<PageRef> = {}): PageRef => ({ id: `id-${relPath}`, title: relPath.split('/').pop()!.replace(/\.page$/, ''), relPath, modified: '2026-11-22T00:00:00.000Z', ...extra })
const section = (relPath: string, pages: PageRef[], extra: Partial<SectionNode> = {}): SectionNode => ({ kind: 'section', id: relPath, name: relPath.split('/').pop()!, color: '#888780', relPath, pages, ...extra })
const group = (relPath: string, children: TreeChild[], extra: Partial<GroupNode> = {}): GroupNode => ({ kind: 'group', id: relPath, name: relPath.split('/').pop()!, relPath, children, ...extra })

// A notebook as the tree lists it (A to Z, inactive last): a category group of clients, a client group
// with pet sections, a loose section, and an inactive group.
const tree = (): TreeChild[] => [
  group('Clients', [
    group('Clients/Doe, Jane', [section('Clients/Doe, Jane/Rex', [ref('Clients/Doe, Jane/Rex/Visit.page'), ref('Clients/Doe, Jane/Rex/Shots.page')]), section('Clients/Doe, Jane/Tom', [ref('Clients/Doe, Jane/Tom/Visit.page')])]),
    group('Clients/Roe, Ann', [section('Clients/Roe, Ann/Kit', [])])
  ]),
  section('Notes', [ref('Notes/Plan.page', { id: 'plan' }), ref('Notes/Plan detail.page', { parentPageId: 'plan' }), ref('Notes/Old.page', { inactive: true })]),
  group('Zoo', [section('Zoo/Ape', [ref('Zoo/Ape/One.page')])], { inactive: true })
]

const shown = (children: TreeChild[], overrides: Map<string, boolean>): string[] => flattenTree(children, overrides).map((r) => `${'  '.repeat(r.depth)}${r.kind}:${r.rel.split('/').pop()}${r.kind !== 'page' ? (r.open ? ' open' : ' closed') : ''}`)

describe('page list with groups', () => {
  it('starts with groups and the notebook’s own sections closed, and sections inside a group open', () => {
    expect(defaultOpen('group', 'Clients')).toBe(false)
    expect(defaultOpen('group', 'Clients/Doe, Jane')).toBe(false)
    expect(defaultOpen('section', 'Notes')).toBe(false)
    expect(defaultOpen('section', 'Clients/Doe, Jane/Rex')).toBe(true)
    expect(shown(tree(), new Map())).toEqual(['group:Clients closed', 'section:Notes closed', 'group:Zoo closed'])
  })

  it('lists open groups and sections in tree order, at their depth, with the pages of open sections', () => {
    const o = new Map([
      ['Clients', true],
      ['Clients/Doe, Jane', true],
      ['Notes', true]
    ])
    expect(shown(tree(), o)).toEqual([
      'group:Clients open',
      '  group:Doe, Jane open',
      '    section:Rex open',
      '      page:Visit.page',
      '      page:Shots.page',
      '    section:Tom open',
      '      page:Visit.page',
      '  group:Roe, Ann closed',
      'section:Notes open',
      '  page:Plan.page',
      '  page:Plan detail.page',
      '  page:Old.page',
      'group:Zoo closed'
    ])
    const rows = flattenTree(tree(), o)
    // Counts take in every page inside, open or folded; places among siblings are for ARIA.
    expect(rows.find((r) => r.rel === 'Clients')).toMatchObject({ kind: 'group', count: 3, posinset: 1, setsize: 3 })
    expect(rows.find((r) => r.rel === 'Clients/Roe, Ann')).toMatchObject({ count: 0, posinset: 2, setsize: 2, depth: 1 })
    expect(rows.find((r) => r.rel === 'Zoo')).toMatchObject({ inactive: true, count: 1, open: false })
    expect(rows.find((r) => r.rel === 'Clients/Doe, Jane/Rex/Shots.page')).toMatchObject({ kind: 'page', sectionRel: 'Clients/Doe, Jane/Rex', posinset: 2, setsize: 2, depth: 3, sub: false })
    // A sub-page is marked only under a parent in the same section.
    expect(rows.find((r) => r.rel === 'Notes/Plan detail.page')).toMatchObject({ sub: true })
    expect(rows.find((r) => r.rel === 'Notes/Old.page')).toMatchObject({ sub: false, page: { inactive: true } })
    expect(countPages(tree())).toBe(7)
  })

  it('folds a section inside an open group, and keeps only changes from the starting state', () => {
    let o = withOpen(new Map(), 'group', 'Clients', true)
    o = withOpen(o, 'group', 'Clients/Doe, Jane', true)
    o = withOpen(o, 'section', 'Clients/Doe, Jane/Rex', false)
    expect([...o]).toEqual([
      ['Clients', true],
      ['Clients/Doe, Jane', true],
      ['Clients/Doe, Jane/Rex', false]
    ])
    expect(shown(tree(), o).slice(0, 5)).toEqual(['group:Clients open', '  group:Doe, Jane open', '    section:Rex closed', '    section:Tom open', '      page:Visit.page'])
    // Back to the starting state, the change is dropped.
    o = withOpen(o, 'section', 'Clients/Doe, Jane/Rex', true)
    expect(o.has('Clients/Doe, Jane/Rex')).toBe(false)
    expect(isOpen(o, 'section', 'Clients/Doe, Jane/Rex')).toBe(true)
  })

  it('opens the sections and groups that hold the open page, and nothing else', () => {
    expect(ancestorsOf('Clients/Doe, Jane/Rex/Visit.page')).toEqual(['Clients', 'Clients/Doe, Jane', 'Clients/Doe, Jane/Rex'])
    expect(ancestorsOf('Notes')).toEqual([])
    const folded = new Map([['Clients/Doe, Jane/Rex', false]])
    const o = openAncestors(folded, tree(), 'Clients/Doe, Jane/Rex/Shots.page')
    expect(isOpen(o, 'group', 'Clients')).toBe(true)
    expect(isOpen(o, 'group', 'Clients/Doe, Jane')).toBe(true)
    expect(isOpen(o, 'section', 'Clients/Doe, Jane/Rex')).toBe(true)
    expect(isOpen(o, 'group', 'Clients/Roe, Ann')).toBe(false)
    // Already in view: the same state comes back, so nothing redraws.
    expect(openAncestors(o, tree(), 'Clients/Doe, Jane/Rex/Visit.page')).toBe(o)
  })

  it('drops states of sections and groups that are gone, and follows a rename or move', () => {
    const o = new Map([
      ['Clients', true],
      ['Gone', true],
      ['Clients/Doe, Jane/Rex', false],
      ['Clients/Doe, Janet', true],
      ['Notes', false]
    ])
    // 'Notes' closed is its starting state; 'Gone' and 'Doe, Janet' are not in the notebook.
    expect([...pruneOverrides(o, { children: tree() })]).toEqual([
      ['Clients', true],
      ['Clients/Doe, Jane/Rex', false]
    ])
    // Renaming 'Doe, Jane' moves its own state and its sections', and leaves 'Doe, Janet' alone.
    const renamed = remapOverrides(o, 'Clients/Doe, Jane', 'Clients/Doe, Jane B')
    expect(renamed.get('Clients/Doe, Jane B/Rex')).toBe(false)
    expect(renamed.get('Clients/Doe, Janet')).toBe(true)
    expect(renamed.has('Clients/Doe, Jane/Rex')).toBe(false)
    // Nothing inside: the same map.
    expect(remapOverrides(o, 'Elsewhere', 'Moved')).toBe(o)
    expect(remapOverrides(o, '', 'Moved')).toBe(o)
  })

  it('stores the states per notebook and reads back only what is sound', () => {
    expect(pageTreeStorageKey('abc123')).toBe('pagebinder.pageTree.abc123')
    const o = new Map([
      ['Clients', true],
      ['Clients/Doe, Jane/Rex', false]
    ])
    const text = serializeOverrides(o)
    expect(JSON.parse(text)).toEqual({ open: ['Clients'], closed: ['Clients/Doe, Jane/Rex'] })
    expect([...parseOverrides(text)]).toEqual([...o].reverse())
    for (const bad of [null, '', 'not json', '42', '{"open":"Clients"}', '[1,2]']) expect(parseOverrides(bad).size).toBe(0)
    expect([...parseOverrides('{"open":["A",7,""],"closed":[null,"B"]}')]).toEqual([
      ['B', false],
      ['A', true]
    ])
  })

  it('selects a run of shown pages with Shift, across sections, in either direction', () => {
    const o = new Map([
      ['Clients', true],
      ['Clients/Doe, Jane', true],
      ['Notes', true]
    ])
    const rows = flattenTree(tree(), o)
    expect(pageRange(rows, 'Clients/Doe, Jane/Rex/Shots.page', 'Notes/Plan.page')).toEqual(['Clients/Doe, Jane/Rex/Shots.page', 'Clients/Doe, Jane/Tom/Visit.page', 'Notes/Plan.page'])
    expect(pageRange(rows, 'Notes/Plan.page', 'Clients/Doe, Jane/Rex/Shots.page')).toEqual(['Clients/Doe, Jane/Rex/Shots.page', 'Clients/Doe, Jane/Tom/Visit.page', 'Notes/Plan.page'])
    // A page folded out of view cannot end a run.
    expect(pageRange(rows, 'Notes/Plan.page', 'Zoo/Ape/One.page')).toEqual([])
  })
})
