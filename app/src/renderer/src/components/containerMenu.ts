import { SECTION_COLORS, type TreeChild } from '@shared/types'
import type { MenuItem } from './ContextMenu'
import type { TemplateInfo } from '../../../preload/api'

/** The top border of an inactive tab, and the mark of an inactive section or group, in place of its colour. */
export const INACTIVE_GREY = '#c4c2bb'

/** The colour that marks a section group (its tab's top border, its icon in the page list). */
export const GROUP_COLOR = '#7F77DD'

export interface ContainerMenuActions {
  templates: TemplateInfo[]
  /** The Templates notebook is open: its sections take no default template. */
  templateMode?: boolean
  onRename: (rel: string) => void
  onMoveCopy: (node: TreeChild) => void
  onSetInactive: (node: TreeChild, inactive: boolean) => void
  onSetColor: (rel: string, color: string) => void
  onSetDefaultTemplate: (rel: string, ref: string | null) => void
  onDelete: (node: TreeChild) => void
}

/**
 * A section's or section group's right-click menu (its tab, or its row in the page list with groups):
 * rename, move or copy, mark inactive or active, and for a section its colour and default template.
 */
export function containerMenuItems(node: TreeChild, a: ContainerMenuActions): MenuItem[] {
  const { templates } = a
  // Two templates with the same name are told apart by their section.
  const named = (t: TemplateInfo): string => (templates.some((o) => o !== t && o.name === t.name) ? `${t.name} (${t.section})` : t.name)
  const defaultRef = node.kind === 'section' ? node.defaultTemplate : undefined
  const current = defaultRef ? templates.find((t) => t.ref === defaultRef) : undefined
  return [
    { label: 'Rename…', onClick: () => a.onRename(node.relPath) },
    { label: 'Move or copy…', onClick: () => a.onMoveCopy(node) },
    { label: node.inactive ? 'Mark active' : 'Mark inactive', onClick: () => a.onSetInactive(node, !node.inactive) },
    ...(node.kind === 'section'
      ? [
          { separator: true },
          { swatches: { color: SECTION_COLORS.join(','), current: node.color, onPick: (c: string) => a.onSetColor(node.relPath, c) } },
          ...(a.templateMode
            ? []
            : [
                { separator: true },
                { label: `Default template: ${current ? named(current) : 'blank page'}`, heading: true },
                { label: '   Use a blank page', onClick: () => a.onSetDefaultTemplate(node.relPath, null) },
                ...templates.map((t) => ({ label: `   Use “${named(t)}”`, onClick: () => a.onSetDefaultTemplate(node.relPath, t.ref) }))
              ])
        ]
      : []),
    { separator: true },
    { label: node.kind === 'section' ? 'Delete section…' : 'Delete section group…', onClick: () => a.onDelete(node) }
  ]
}
