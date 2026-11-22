import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createNotebook, openNotebook } from '../src/main/storage/notebook'
import { createSection, createGroup, renameContainer, setPagesInactive } from '../src/main/storage/section'
import { moveContainer } from '../src/main/storage/copymove'
import { createPage } from '../src/main/storage/page'
import { SearchIndex } from '../src/main/search/index'
import { treeFromIndex, applyTreeToIndex, refreshContainer } from '../src/main/search/tree'
import { isUnderRel, moveNavigation, moveTreeChild, pagesBySection, parentGroupRel, remapRelPrefix, sectionOfPage, withMovedContents } from '../src/shared/treePaths'
import type { GroupNode, NotebookTree, PageRef, SectionNode, TreeChild } from '../src/shared/types'
import { tempDir, removeDir } from './helpers'

const ref = (relPath: string, id = `id-${relPath}`): PageRef => ({ id, title: relPath.split('/').pop()!.replace(/\.page$/, ''), relPath, modified: '2026-11-22T00:00:00.000Z' })
const section = (relPath: string, pages: string[], id = relPath): SectionNode => ({ kind: 'section', id, name: relPath.split('/').pop()!, color: '#888780', relPath, pages: pages.map((p) => ref(`${relPath}/${p}.page`)) })
const group = (relPath: string, children: TreeChild[], id = relPath): GroupNode => ({ kind: 'group', id, name: relPath.split('/').pop()!, relPath, children })
const notebook = (children: TreeChild[]): NotebookTree => ({ root: '/nb', meta: { id: 'nb', name: 'nb' } as NotebookTree['meta'], children, regenerated: [] })

describe('paths in the tree', () => {
  it('moves a path with the section or group it lies in, by whole folder names', () => {
    expect(remapRelPrefix('Clients/Doe, Jane/Rex/Visit.page', 'Clients/Doe, Jane', 'Clients/Doe, Jane B')).toBe('Clients/Doe, Jane B/Rex/Visit.page')
    expect(remapRelPrefix('Clients/Doe, Jane', 'Clients/Doe, Jane', 'Clients/Doe, Jane B')).toBe('Clients/Doe, Jane B')
    // Renaming 'Doe, Jane' leaves 'Doe, Janet' alone.
    expect(remapRelPrefix('Clients/Doe, Janet/Rex/Visit.page', 'Clients/Doe, Jane', 'Clients/Doe, Jane B')).toBe('Clients/Doe, Janet/Rex/Visit.page')
    expect(remapRelPrefix('Clients', 'Clients/Doe, Jane', 'Clients/Doe, Jane B')).toBe('Clients')
    // A move into a group, and out of one.
    expect(remapRelPrefix('Done/Done list.page', 'Done', 'Archive/Done')).toBe('Archive/Done/Done list.page')
    expect(remapRelPrefix('Archive/Done/Done list.page', 'Archive/Done', 'Done 2')).toBe('Done 2/Done list.page')
    // The notebook itself never moves, and a move to the same place changes nothing.
    expect(remapRelPrefix('Notes/A.page', '', 'Elsewhere')).toBe('Notes/A.page')
    expect(remapRelPrefix('Notes/A.page', 'Notes', 'Notes')).toBe('Notes/A.page')
  })

  it('tells whether a path lies in a section or group, and finds a page\'s section and a container\'s parent', () => {
    expect(isUnderRel('Clients/Doe, Jane/Rex', 'Clients/Doe, Jane')).toBe(true)
    expect(isUnderRel('Clients/Doe, Jane', 'Clients/Doe, Jane')).toBe(true)
    expect(isUnderRel('Clients/Doe, Janet/Rex', 'Clients/Doe, Jane')).toBe(false)
    expect(isUnderRel('Clients', 'Clients/Doe, Jane')).toBe(false)
    expect(isUnderRel('anything/at/all', '')).toBe(true)
    expect(sectionOfPage('Clients/Doe, Jane/Rex/Visit.page')).toBe('Clients/Doe, Jane/Rex')
    expect(sectionOfPage('Notes/First page.page')).toBe('Notes')
    expect(parentGroupRel('Clients/Doe, Jane/Rex')).toBe('Clients/Doe, Jane')
    expect(parentGroupRel('Notes')).toBe('')
  })

  it('splits a selection of pages by their own sections, keeping their order', () => {
    const a1 = ref('Doe, Jane/Rex/A1.page')
    const b1 = ref('Doe, Jane/Tom/B1.page')
    const a2 = ref('Doe, Jane/Rex/A2.page')
    const c1 = ref('Doe, Janet/Rex/C1.page')
    const split = pagesBySection([a1, b1, a2, c1])
    expect([...split.keys()]).toEqual(['Doe, Jane/Rex', 'Doe, Jane/Tom', 'Doe, Janet/Rex'])
    expect(split.get('Doe, Jane/Rex')).toEqual([a1, a2])
    expect(split.get('Doe, Jane/Tom')![0]).toBe(b1)
    expect(split.get('Doe, Janet/Rex')).toEqual([c1])
    // Pages of one section, as the page list sends them today: one call, as before.
    expect([...pagesBySection([a1, a2]).entries()]).toEqual([['Doe, Jane/Rex', [a1, a2]]])
    expect(pagesBySection([]).size).toBe(0)
  })
})

describe('where the window goes when a section or group moves', () => {
  it('follows the open section and page when their section is renamed', () => {
    expect(moveNavigation({ groupRel: 'G', sectionRel: 'G/S', pageRel: 'G/S/P.page' }, 'G/S', 'G/T')).toEqual({ groupRel: 'G', sectionRel: 'G/T', pageRel: 'G/T/P.page' })
  })

  it('follows them when a group that holds them is renamed or moved', () => {
    expect(moveNavigation({ groupRel: 'G', sectionRel: 'G/S', pageRel: 'G/S/P.page' }, 'G', 'H')).toEqual({ groupRel: 'H', sectionRel: 'H/S', pageRel: 'H/S/P.page' })
    expect(moveNavigation({ groupRel: 'Cat/Doe', sectionRel: 'Cat/Doe/Rex', pageRel: 'Cat/Doe/Rex/Visit.page' }, 'Cat', 'Old/Cat')).toEqual({ groupRel: 'Old/Cat/Doe', sectionRel: 'Old/Cat/Doe/Rex', pageRel: 'Old/Cat/Doe/Rex/Visit.page' })
  })

  it('puts the breadcrumb on the group the open section was moved into', () => {
    expect(moveNavigation({ groupRel: '', sectionRel: 'Done', pageRel: 'Done/Done list.page' }, 'Done', 'Archive/Done')).toEqual({ groupRel: 'Archive', sectionRel: 'Archive/Done', pageRel: 'Archive/Done/Done list.page' })
    expect(moveNavigation({ groupRel: 'Archive', sectionRel: 'Archive/Done', pageRel: 'Archive/Done/Done list.page' }, 'Archive/Done', 'Done')).toEqual({ groupRel: '', sectionRel: 'Done', pageRel: 'Done/Done list.page' })
  })

  it('follows a breadcrumb level inside the moved group when no section is open there', () => {
    expect(moveNavigation({ groupRel: 'G/Empty', sectionRel: null, pageRel: null }, 'G', 'H')).toEqual({ groupRel: 'H/Empty', sectionRel: null, pageRel: null })
  })

  it('leaves everything where it is when another section or group moves', () => {
    const nav = { groupRel: 'Clients/Doe, Janet', sectionRel: 'Clients/Doe, Janet/Rex', pageRel: 'Clients/Doe, Janet/Rex/Visit.page' }
    expect(moveNavigation(nav, 'Clients/Doe, Jane', 'Clients/Doe, Jane B')).toEqual(nav)
    expect(moveNavigation({ groupRel: '', sectionRel: null, pageRel: null }, 'Notes', 'Archive/Notes')).toEqual({ groupRel: '', sectionRel: null, pageRel: null })
  })
})

describe('a renamed or moved section or group, shown with its contents', () => {
  it('moves every path inside a node, and the IDs that are paths', () => {
    const before = group('G', [section('G/S', ['P']), group('G/Sub', [section('G/Sub/T', [], 'kept-id')], 'kept-group-id')])
    ;(before.children[0] as SectionNode).pages.push({ ...ref('G/S/Damaged.page'), id: 'folder:G/S/Damaged.page' })
    const moved = moveTreeChild(before, 'G', 'Archive/G') as GroupNode
    expect(moved.relPath).toBe('Archive/G')
    expect(moved.id).toBe('Archive/G')
    const s = moved.children[0] as SectionNode
    expect(s.relPath).toBe('Archive/G/S')
    expect(s.pages.map((p) => [p.relPath, p.id])).toEqual([
      ['Archive/G/S/P.page', 'id-G/S/P.page'],
      ['Archive/G/S/Damaged.page', 'folder:Archive/G/S/Damaged.page']
    ])
    const sub = moved.children[1] as GroupNode
    expect([sub.relPath, sub.id, sub.children[0]!.relPath, sub.children[0]!.id]).toEqual(['Archive/G/Sub', 'kept-group-id', 'Archive/G/Sub/T', 'kept-id'])
    // Without pages (a copy): the sections and groups only.
    expect((moveTreeChild(before, 'G', 'G 2', { pages: false }) as GroupNode).children.map((c) => (c.kind === 'section' ? c.pages.length : c.children.length))).toEqual([0, 1])
    // The node given is not changed.
    expect(before.relPath).toBe('G')
  })

  it('fills in a renamed section\'s pages and leaves everything else as it is', () => {
    const before = section('Notes', ['A', 'B'])
    const other = section('Other', ['C'])
    const returned = notebook([{ ...section('Notes 2', []), name: 'Notes 2' }, other])
    const shown = withMovedContents(returned, before, 'Notes 2')
    const notes = shown.children[0] as SectionNode
    expect(notes.name).toBe('Notes 2')
    expect(notes.pages.map((p) => [p.relPath, p.id])).toEqual([
      ['Notes 2/A.page', 'id-Notes/A.page'],
      ['Notes 2/B.page', 'id-Notes/B.page']
    ])
    expect(shown.children[1]).toBe(other)
  })

  it('fills in a group moved into another group, and only where the reply left it empty', () => {
    const before = group('Doe, Jane', [section('Doe, Jane/Rex', ['Visit']), section('Doe, Jane/Tom', ['Shots'])])
    const returned = notebook([group('Clients', [group('Clients/Doe, Jane', []), group('Clients/Doe, Janet', [section('Clients/Doe, Janet/Rex', ['Other'])])])])
    const shown = withMovedContents(returned, before, 'Clients/Doe, Jane')
    const clients = shown.children[0] as GroupNode
    const jane = clients.children[0] as GroupNode
    expect(jane.children.map((c) => c.relPath)).toEqual(['Clients/Doe, Jane/Rex', 'Clients/Doe, Jane/Tom'])
    expect((jane.children[0] as SectionNode).pages[0]!.relPath).toBe('Clients/Doe, Jane/Rex/Visit.page')
    // The other client, and the reply's own listing, are untouched.
    expect(clients.children[1]).toBe((returned.children[0] as GroupNode).children[1])
    // A reply that already lists the contents comes back as it is.
    expect(withMovedContents(shown, before, 'Clients/Doe, Jane')).toBe(shown)
    // A section the reply lists with pages keeps its own list.
    const partly = notebook([group('Clients', [group('Clients/Doe, Jane', [section('Clients/Doe, Jane/Rex', ['Fresh']), section('Clients/Doe, Jane/Tom', [])])])])
    const filled = withMovedContents(partly, before, 'Clients/Doe, Jane')
    const parts = ((filled.children[0] as GroupNode).children[0] as GroupNode).children as SectionNode[]
    expect(parts.map((s) => s.pages.map((p) => p.title))).toEqual([['Fresh'], ['Shots']])
    // Nothing is added where the reply has no such node.
    expect(withMovedContents(returned, before, 'Nowhere')).toBe(returned)
  })

  it('shows a copy with its sections and groups but leaves its pages to the folder check', () => {
    const before = group('G', [section('G/S', ['P']), group('G/Sub', [section('G/Sub/T', ['Q'])])])
    const filled = withMovedContents(notebook([group('G', []), group('G 2', [])]), before, 'G 2', { pages: false })
    const copy = filled.children[1] as GroupNode
    expect(copy.children.map((c) => c.relPath)).toEqual(['G 2/S', 'G 2/Sub'])
    expect((copy.children[0] as SectionNode).pages).toEqual([])
    expect((copy.children[1] as GroupNode).children.map((c) => [c.relPath, (c as SectionNode).pages.length])).toEqual([['G 2/Sub/T', 0]])
    // The original is left alone, and with pages the copy's paths would be the original's, moved.
    expect(filled.children[0]).toEqual(group('G', []))
    const withPages = withMovedContents(notebook([group('G 2', [])]), before, 'G 2').children[0] as GroupNode
    expect((withPages.children[0] as SectionNode).pages.map((p) => p.relPath)).toEqual(['G 2/S/P.page'])
  })
})

describe('the tree the main process replies with straight after a rename or move', () => {
  let dir: string
  let root: string
  beforeEach(async () => {
    dir = await tempDir()
    root = await createNotebook(dir, 'nb')
  })
  afterEach(async () => {
    await removeDir(dir)
  })

  /** The index as the open notebook has it after a folder check, and the tree it gives. */
  const indexed = async (): Promise<{ index: SearchIndex; tree: () => NotebookTree }> => {
    const scanned = await openNotebook(root)
    const index = new SearchIndex(root)
    await index.open()
    applyTreeToIndex(index, scanned)
    return { index, tree: () => treeFromIndex(index, root, scanned.meta)! }
  }
  /** What tree:changed brings once the background folder check has finished. */
  const afterFolderCheck = async (): Promise<NotebookTree> => {
    const { index, tree } = await indexed()
    const t = tree()
    index.close()
    return t
  }
  const find = (children: TreeChild[], rel: string): TreeChild | undefined => {
    for (const c of children) {
      if (c.relPath === rel) return c
      if (c.kind === 'group') {
        const inner = find(c.children, rel)
        if (inner) return inner
      }
    }
    return undefined
  }

  it('is filled in to what the folder check will list, for a renamed group and a moved section', async () => {
    const clients = await createGroup(root, '', 'Clients')
    const jane = await createGroup(root, clients, 'Doe, Jane')
    const janet = await createGroup(root, clients, 'Doe, Janet')
    const rex = await createSection(root, jane, 'Rex', '#1D9E75')
    const tom = await createSection(root, jane, 'Tom', '#D85A30')
    await createSection(root, janet, 'Rex', '#378ADD')
    const visit = await createPage(root, rex, 'Visit')
    await createPage(root, rex, 'Shots')
    await createPage(root, tom, 'Intake')
    await setPagesInactive(root, rex, [visit.doc.id], true)

    // Rename the group, as section:rename does: drop the old rows, refresh its parent.
    let { index, tree } = await indexed()
    let before = find(tree().children, jane)!
    const renamed = await renameContainer(root, jane, 'Doe, Jane B')
    index.removeUnder(jane)
    await refreshContainer(index, root, parentGroupRel(renamed))
    const replied = tree()
    index.close()
    expect((find(replied.children, renamed) as GroupNode).children).toEqual([])
    expect(withMovedContents(replied, before, renamed).children).toEqual((await afterFolderCheck()).children)

    // Move a section out to the notebook, as section:move does: drop its rows, refresh both containers.
    ;({ index, tree } = await indexed())
    const rexNow = `${renamed}/Rex`
    before = find(tree().children, rexNow)!
    const moved = await moveContainer(root, rexNow, '')
    index.removeUnder(rexNow)
    await refreshContainer(index, root, renamed)
    await refreshContainer(index, root, '')
    const replied2 = tree()
    index.close()
    expect((find(replied2.children, moved) as SectionNode).pages).toEqual([])
    const shown = withMovedContents(replied2, before, moved)
    expect(shown.children).toEqual((await afterFolderCheck()).children)
    expect((find(shown.children, moved) as SectionNode).pages.map((p) => [p.title, !!p.inactive])).toEqual([
      ['Shots', false],
      ['Visit', true]
    ])
  })
})
