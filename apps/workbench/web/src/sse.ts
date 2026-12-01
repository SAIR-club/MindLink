/** Reads a `text/event-stream` response and hands each decoded event to the caller. */
export async function readSse(
  response: Response,
  onEvent: (event: string, data: unknown) => void,
): Promise<void> {
  const body = response.body
  if (body === null) throw new Error('这个回答没有可读的流。')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    for (;;) {
      const split = buffer.indexOf('\n\n')
      if (split < 0) break
      const block = buffer.slice(0, split)
      buffer = buffer.slice(split + 2)
      let event = 'message'
      const data: string[] = []
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim()
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
      }
      if (data.length === 0) continue
      try {
        onEvent(event, JSON.parse(data.join('\n')))
      } catch {
        // A malformed event is skipped; the stream can still carry the answer.
      }
    }
  }
}
