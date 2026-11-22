import type { CSSProperties, JSX } from 'react'
import { useEffect, useRef, useState } from 'react'
import type { PageRef } from '@shared/types'
import type { MenuItem } from './ContextMenu'
import type { TemplateInfo } from '../../../preload/api'

/**
 * What the page lists share (PageList, and PageTree for View > Show Groups in Page List): the box a
 * page is named in, a page's right-click menu, and the + menu, so the two lists cannot drift apart.
 */

/**
 * A page's name being typed, in place of its row: Enter or leaving the box keeps it, Escape does not.
 * `style` and `rel` (data-rel) are for the page list with groups, which indents its rows and finds them by rel.
 */
export function RenameRow({ page, onCommit, onCancel, style, rel }: { page: PageRef; onCommit: (title: string) => void; onCancel: () => void; style?: CSSProperties; rel?: string }): JSX.Element {
  const [value, setValue] = useState(page.title)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const commit = (): void => {
    const t = value.trim()
    if (t && t !== page.title) onCommit(t)
    else onCancel()
  }
  return (
    <div className="page-row renaming" style={style} data-rel={rel}>
      <input
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
          if (e.key === 'Escape') onCancel()
        }}
      />
    </div>
  )
}

export interface PageMenuActions {
  onStartRename: (rel: string) => void
  onHistory: (rel: string) => void
  onSetInactive: (pages: PageRef[], inactive: boolean) => void
  onCutPages: (pages: PageRef[]) => void
  onCopyPages: (pages: PageRef[]) => void
  onSaveAsTemplate: (page: PageRef) => void
  onDeletePages: (pages: PageRef[]) => void
}

/**
 * A page's right-click menu: for `page` alone, or for the selected pages (`group`, when it holds more
 * than one) as a whole.
 */
export function pageMenuItems(group: PageRef[], page: PageRef, templateMode: boolean, a: PageMenuActions): MenuItem[] {
  const noun = templateMode ? 'templates' : 'pages'
  if (group.length > 1) {
    const someActive = group.some((p) => !p.inactive)
    const someInactive = group.some((p) => p.inactive)
    return [
      { label: `Cut ${group.length} ${noun}`, onClick: () => a.onCutPages(group) },
      { label: `Copy ${group.length} ${noun}`, onClick: () => a.onCopyPages(group) },
      ...(someActive ? [{ label: `Mark ${group.length} ${noun} inactive`, onClick: () => a.onSetInactive(group, true) }] : []),
      ...(someInactive ? [{ label: `Mark ${group.length} ${noun} active`, onClick: () => a.onSetInactive(group, false) }] : []),
      { separator: true },
      { label: `Delete ${group.length} ${noun}`, onClick: () => a.onDeletePages(group) }
    ]
  }
  return [
    { label: 'Rename…', onClick: () => a.onStartRename(page.relPath) },
    { label: 'Page history…', onClick: () => a.onHistory(page.relPath) },
    { label: page.inactive ? 'Mark active' : 'Mark inactive', onClick: () => a.onSetInactive([page], !page.inactive) },
    { separator: true },
    { label: templateMode ? 'Cut template' : 'Cut page', onClick: () => a.onCutPages([page]) },
    { label: templateMode ? 'Copy template' : 'Copy page', onClick: () => a.onCopyPages([page]) },
    ...(templateMode ? [] : [{ label: 'Save as template…', onClick: () => a.onSaveAsTemplate(page) }]),
    { separator: true },
    { label: templateMode ? 'Delete template' : 'Delete page', onClick: () => a.onDeletePages([page]) }
  ]
}

/** Templates the + menu offers: none in the Templates notebook itself. */
export function offeredTemplates(templates: TemplateInfo[], templateMode: boolean): TemplateInfo[] {
  return templateMode ? [] : templates
}

/**
 * The + menu: a new page, the copied or cut pages, and a page from each template. Templates are listed
 * by their section in the Templates notebook, under its name when there are several.
 */
export function addMenuItems(o: {
  templateMode: boolean
  templates: TemplateInfo[]
  copiedPageTitle: string | null
  onAdd: () => void
  onPastePage: () => void
  onAddFromTemplate: (ref: string) => void
}): MenuItem[] {
  const offered = offeredTemplates(o.templates, o.templateMode)
  const templateSections = [...new Set(offered.map((t) => t.section))]
  return [
    { label: o.templateMode ? 'New template' : 'New page', onClick: o.onAdd },
    ...(o.copiedPageTitle ? [{ label: `${o.templateMode ? 'Paste template here' : 'Paste page here'}: ${o.copiedPageTitle}`, onClick: o.onPastePage }] : []),
    ...templateSections.flatMap((name): MenuItem[] => [
      { separator: true },
      ...(templateSections.length > 1 ? [{ label: name, heading: true }] : []),
      ...offered.filter((t) => t.section === name).map((t) => ({ label: `From template: ${t.name}`, onClick: () => o.onAddFromTemplate(t.ref) }))
    ])
  ]
}
