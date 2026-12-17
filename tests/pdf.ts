const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

/**
 * A minimal, valid PDF with Latin text on each page, one line for each line of its string, an empty string for a page
 * with no text, and the document title given, if any (Latin only).
 */
export function pdfOf(
  pages: readonly string[],
  info: { readonly title?: string } = {},
): Uint8Array {
  const objects: string[] = []
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  objects[2] = `<< /Type /Pages /Kids [${pages.map((_, index) => `${3 + index * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`
  const font = 3 + pages.length * 2
  pages.forEach((text, index) => {
    const page = 3 + index * 2
    const lines = text
      .split('\n')
      .map((line) => `(${line}) Tj`)
      .join(' T* ')
    const stream = text === '' ? '' : `BT /F1 12 Tf 14 TL 50 700 Td ${lines} ET`
    objects[page] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${page + 1} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`
    objects[page + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  })
  objects[font] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  if (info.title !== undefined) objects[font + 1] = `<< /Title (${info.title}) >>`
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = body.length
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`
  }
  const xref = body.length
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`
  for (let id = 1; id < objects.length; id += 1) {
    body += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`
  }
  const infoRef = info.title === undefined ? '' : ` /Info ${font + 1} 0 R`
  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R${infoRef} >>\nstartxref\n${xref}\n%%EOF\n`
  return bytes(body)
}
