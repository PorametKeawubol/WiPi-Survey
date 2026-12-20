import type { Block, Picture } from './enterpriseReport'

const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const encoder = new TextEncoder()
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  return value
})

// DOCX is an OPC package. Store entries verbatim: floor plans and logos are already compressed.
function packageParts(parts: Map<string, string | Uint8Array<ArrayBuffer>>) {
  const files: BlobPart[] = [], directory: BlobPart[] = []
  let offset = 0, directorySize = 0
  for (const [name, content] of parts) {
    const data = typeof content === 'string' ? encoder.encode(content) : content
    const path = encoder.encode(name)
    let crc = 0xffffffff
    for (const byte of data) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(12, 33, true) // DOS date: 1980-01-01
    local.setUint32(14, crc ^ 0xffffffff, true)
    local.setUint32(18, data.length, true)
    local.setUint32(22, data.length, true)
    local.setUint16(26, path.length, true)
    const central = new DataView(new ArrayBuffer(46))
    central.setUint32(0, 0x02014b50, true)
    central.setUint16(4, 20, true)
    new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4))
    central.setUint32(42, offset, true)
    files.push(local.buffer, path, data)
    directory.push(central.buffer, path)
    offset += 30 + path.length + data.length
    directorySize += 46 + path.length
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, parts.size, true)
  end.setUint16(10, parts.size, true)
  end.setUint32(12, directorySize, true)
  end.setUint32(16, offset, true)
  return new Blob([...files, ...directory, end.buffer], { type: mime })
}

const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006'
const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships'
const escapeXml = (text: string) => text.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

function run(text: string, size: number, color: string, bold = false) {
  const value = escapeXml(text).replace(/\r?\n/g, '</w:t><w:br/><w:t xml:space="preserve">')
  return `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Tahoma"/>${bold ? '<w:b/><w:bCs/>' : ''}<w:color w:val="${color}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/><w:lang w:val="en-US" w:bidi="th-TH"/></w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`
}

function wordTable(block: Extract<Block, { kind: 'table' }>) {
  const columns = block.widths.map(w => w * 100)
  const rows = [block.headers, ...block.rows].map((row, index) => {
    const header = !index
    const cells = row.map((value, i) => `<w:tc><w:tcPr><w:tcW w:w="${columns[i]}" w:type="dxa"/><w:shd w:fill="${header ? '163A55' : index % 2 ? 'F0F5F8' : 'FFFFFF'}"/></w:tcPr><w:p><w:pPr><w:spacing w:before="55" w:after="55"/></w:pPr>${run(value, 17, header ? 'FFFFFF' : '19354C', header || !i)}</w:p></w:tc>`)
    return `<w:tr><w:trPr><w:cantSplit/>${header ? '<w:tblHeader/>' : ''}</w:trPr>${cells.join('')}</w:tr>`
  })
  return `<w:tbl><w:tblPr><w:tblW w:w="10000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${columns.map(w => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows.join('')}</w:tbl>`
}

export function wordFile(blocks: Block[]) {
  const parts = new Map<string, string | Uint8Array<ArrayBuffer>>()
  const links: string[] = []
  function picture(image: Picture, logos: boolean, label: string) {
    const id = links.length + 1
    const name = `media/image${id}.${image.src.startsWith('data:image/png;') ? 'png' : 'jpeg'}`
    const binary = atob(image.src.slice(image.src.indexOf(',') + 1))
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    parts.set('word/' + name, bytes)
    links.push(`<Relationship Id="rId${id}" Type="${office}/image" Target="${name}"/>`)
    // 36,000 EMU/mm. Constrain portrait drawings as well as wide plans.
    const scale = Math.min((logos ? 48 : 174) / image.width, (logos ? 18 : 145) / image.height) * 36000
    const size = `cx="${Math.round(image.width * scale)}" cy="${Math.round(image.height * scale)}"`
    return `<w:r><w:drawing><wp:inline><wp:extent ${size}/><wp:docPr id="${id}" name="Picture ${id}" descr="${escapeXml(label)}"/><a:graphic><a:graphicData uri="${drawing}/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Image ${id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  }
  const body = blocks.map(block => {
    if (block.kind === 'table') return wordTable(block)
    if (block.kind === 'pictures') {
      const images = block.pictures.map(image => picture(image, block.logos, block.label))
      return `<w:p><w:pPr><w:keepNext/><w:jc w:val="center"/></w:pPr>${images.join(run('        ', 20, 'FFFFFF'))}</w:p>`
    }
    const { kind, text } = block
    const heading = kind !== 'text' && kind !== 'note'
    const size = { title: 42, page: 32, heading: 28, subheading: 23, text: 21, note: 18 }[kind]
    const props = `${heading ? '<w:keepNext/>' : ''}${kind === 'page' ? '<w:pageBreakBefore/>' : ''}<w:spacing w:before="${heading ? 220 : 80}" w:after="100"/>`
    return `<w:p><w:pPr>${props}</w:pPr>${run(text, size, kind === 'note' ? '445E71' : heading ? '005D8C' : '19354C', heading)}</w:p>`
  }).join('')
  parts.set('[Content_Types].xml', `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="${mime}.main+xml"/></Types>`)
  parts.set('_rels/.rels', `${xml}<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="word/document.xml"/></Relationships>`)
  parts.set('word/_rels/document.xml.rels', `${xml}<Relationships xmlns="${relationships}">${links.join('')}</Relationships>`)
  parts.set('word/document.xml', `${xml}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${office}" xmlns:wp="${drawing}/wordprocessingDrawing" xmlns:a="${drawing}/main" xmlns:pic="${drawing}/picture"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="950" w:right="950" w:bottom="950" w:left="950" w:header="500" w:footer="500" w:gutter="0"/></w:sectPr></w:body></w:document>`)
  return packageParts(parts)
}
