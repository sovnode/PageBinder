import { describe, it, expect } from 'vitest'
import { getSchema } from '@tiptap/core'
import { renderPageHtml } from '../src/shared/render/renderPage'
import { documentExtensions } from '../src/shared/render/extensions'
import { newPageDoc } from '../src/main/storage/page'
import type { PageDoc } from '../src/shared/types'

function docWith(objects: PageDoc['objects']): PageDoc {
  return { ...newPageDoc('Render me'), objects }
}

describe('renderPageHtml', () => {
  it('renders text, lists, tables, task items, images and attachment cards', () => {
    const html = renderPageHtml(
      docWith([
        {
          kind: 'text', id: 'a', x: 96, y: 96, width: 400,
          content: {
            type: 'doc',
            content: [
              { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Heading' }] },
              { type: 'paragraph', content: [{ type: 'text', text: 'Bold', marks: [{ type: 'bold' }] }] },
              { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'done' }] }] }] },
              { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Pass' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '60 m' }] }] }] }] }
            ]
          }
        },
        { kind: 'image', id: 'b', x: 500, y: 200, width: 200, height: 100, name: 'photo 1.jpg', originalName: 'photo 1.jpg' },
        { kind: 'image', id: 'c', x: 500, y: 400, width: 260, height: 0, name: 'scan.png', originalName: 'scan.png', display: 'card' }
      ])
    )
    expect(html).toContain('<title>Render me</title>')
    expect(html).toContain('class="file-card"')
    expect(html).toContain('href="images/scan.png"')
    expect(html).toContain('<strong>Bold</strong>')
    expect(html).toContain('data-checked="true"')
    expect(html).toContain('<th')
    expect(html).toContain('<td')
    expect(html).toContain('src="images/photo%201.jpg"')
    expect(html).toContain('@page { size: 8.5in 11in; margin: 0; }')
    expect(html).toContain('data-paper-w="816"')
  })

  it('uses the paper size and orientation', () => {
    const doc = docWith([])
    doc.paper = { ...doc.paper, size: 'tabloid', orientation: 'landscape' }
    const html = renderPageHtml(doc)
    expect(html).toContain('@page { size: 17in 11in; margin: 0; }')
    expect(html).toContain('data-paper-w="1632"')
    expect(html).toContain('data-paper-h="1056"')
  })

  it('lays the text of a printout invisibly over its picture, escaped', () => {
    const html = renderPageHtml(docWith([
      { kind: 'image', id: 'p1', x: 96, y: 96, width: 624, height: 800, name: 'r1.png', originalName: 'Report page 1.png', printout: { source: 'Report.pdf', page: 1, text: 'Total <cost> & tax' } },
      { kind: 'image', id: 'i', x: 0, y: 0, width: 100, height: 100, name: 'photo.png', originalName: 'photo.png' }
    ]))
    expect(html).toContain('<div class="printout-text">Total &lt;cost&gt; &amp; tax</div>')
    expect(html.match(/class="printout-text"/g)?.length).toBe(1)
  })

  it('renders paragraph line spacing, and nothing for the standard spacing', () => {
    const para = (text: string, lineHeight?: string) => ({ type: 'paragraph', ...(lineHeight ? { attrs: { lineHeight } } : {}), content: [{ type: 'text', text }] })
    const html = renderPageHtml(docWith([{ kind: 'text', id: 't', x: 0, y: 0, width: 300, content: { type: 'doc', content: [para('Double', '2'), para('Plain'), para('Odd', '7')] } }]))
    expect(html).toContain('<p style="line-height: 2; min-height: 2em;">Double</p>')
    expect(html).toContain('<p>Plain</p>')
    expect(html).toContain('<p>Odd</p>')
  })

  it('renders pictures inside text with their wrap and width, loaded from the images folder', () => {
    const pic = (name: string, wrap: string, width: number) => ({ type: 'textImage', attrs: { name, originalName: `${name} original`, width, wrap } })
    const html = renderPageHtml(docWith([{ kind: 'text', id: 't', x: 0, y: 0, width: 300, content: { type: 'doc', content: [{ type: 'paragraph', content: [pic('a b.png', 'left', 25), { type: 'text', text: 'Beside' }, pic('c.png', 'inline', 50)] }] } }]))
    expect(html).toContain('src="images/a%20b.png"')
    expect(html).toContain('class="text-image wrap-left"')
    expect(html).toContain('style="width: 25%;"')
    expect(html).toContain('class="text-image wrap-inline"')
    const preview = renderPageHtml(docWith([{ kind: 'text', id: 't', x: 0, y: 0, width: 300, content: { type: 'doc', content: [{ type: 'paragraph', content: [pic('c.png', 'right', 100)] }] } }]), { imageBase: '../images/' })
    expect(preview).toContain('src="../images/c.png"')
  })

  it('lays anchored pictures out as floats: side by position, pushed down to their spot, kept inside the text area', async () => {
    const { floatLayout, floatsHtml, withFloats } = await import('../src/shared/render/anchoredPictures')
    const pic = (id: string, x: number, y: number, w = 100, h = 50) => ({ id, name: `${id}.png`, originalName: `${id}.png`, x, y, width: w, height: h })
    // A 400 px box has a 378 px text area.
    const f = floatLayout([pic('a', 10, 40), pic('b', 250, 20)], 400)
    expect(f.map((b) => `${b.kind}:${b.side}`)).toEqual(['pusher:right', 'picture:right', 'pusher:left', 'picture:left'])
    expect(f[0]!.style).toContain('height: 20px')
    expect(f[1]!.style).toContain('margin: 0 28px 0 10px')
    // The left picture cannot sit above the right one's top (20), so its pusher is 40 - 20.
    expect(f[2]!.style).toContain('height: 20px')
    expect(f[3]!.style).toContain('margin: 0 10px 0 10px')
    // Too wide for the box: shrunk to the text area, keeping its shape.
    expect(floatLayout([pic('w', 0, 0, 800, 400)], 400)[1]!.style).toContain('width: 378px; height: 189px')
    const html = withFloats('<ul><li><p>Hi</p></li></ul>', floatsHtml([pic('a', 0, 0)], 400, 'images/'))
    expect(html.startsWith('<ul><li><p><span class="anchored-pusher"')).toBe(true)
    expect(html).toContain('<img class="anchored-picture" data-id="a" src="images/a.png"')
  })

  // PageBinder no longer makes links by itself, but links saved by 1.2.5 (made as a web address was
  // typed, or pasted from email or a web page) must still show and print exactly as before. These
  // strings were captured from 1.2.5's renderer.
  it('renders links saved by 1.2.5 exactly as before, and keeps the link mark', () => {
    const link = (href: string) => ({ type: 'link', attrs: { href, target: '_blank', rel: 'noopener noreferrer nofollow', class: null, title: null } })
    const text = (t: string, marks: object[] = []) => ({ type: 'text', text: t, ...(marks.length ? { marks } : {}) })
    const para = (...content: object[]) => ({ type: 'paragraph', content })
    const notes = 'https://example.com/notes'
    const html = renderPageHtml(docWith([{
      kind: 'text', id: 't', x: 0, y: 0, width: 400,
      content: {
        type: 'doc',
        content: [
          para(text('See '), text('www.example.com', [link('http://www.example.com')]), text(' now')),
          para(text('Bold ', [link(notes)]), text('link', [link(notes), { type: 'bold' }]), text(' after')),
          para(text('Write', [link('mailto:someone@example.com')])),
          // A protocol links do not allow keeps its text, with an empty address, as before.
          para(text('Odd', [link('onenote:///notes')])),
          { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [para(text('Cell link', [link(notes)]))] }] }] }
        ]
      }
    }]))
    const a = (href: string, inner: string) => `<a target="_blank" rel="noopener noreferrer nofollow" href="${href}">${inner}</a>`
    expect(html).toContain(`<p>See ${a('http://www.example.com', 'www.example.com')} now</p>`)
    expect(html).toContain(`<p>${a(notes, 'Bold <strong>link</strong>')} after</p>`)
    expect(html).toContain(`<p>${a('mailto:someone@example.com', 'Write')}</p>`)
    expect(html).toContain(`<p>${a('', 'Odd')}</p>`)
    expect(html).toContain(`<p>${a(notes, 'Cell link')}</p>`)
    // The schema keeps the link mark, first as before (so it wraps other marks the same way), but it
    // no longer stretches over text typed at its end.
    const schema = getSchema(documentExtensions())
    expect(Object.keys(schema.marks)).toEqual(['link', 'textStyle', 'bold', 'code', 'italic', 'strike', 'underline'])
    expect(schema.marks['link']!.spec.inclusive).toBe(false)
  })

  it('escapes the title', () => {
    const doc = docWith([])
    doc.title = '<script>x</script>'
    expect(renderPageHtml(doc)).not.toContain('<script>x')
  })
})
