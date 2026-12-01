/**
 * A server-sent event response a scene route writes itself.
 *
 * The service normally wraps a scene route's answer in JSON. A stream cannot wait for one object, so the route
 * returns this `Response`; Episteme sends it as written. Each event is one `event:`/`data:` pair.
 */

export interface SseSink {
  send(event: string, data: unknown): void
  close(): void
}

const encoder = new TextEncoder()

export function sseResponse(run: (sink: SseSink, signal: AbortSignal) => Promise<void>): Response {
  const abort = new AbortController()
  let closed = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown): void => {
        if (closed) return
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
      }
      const close = (): void => {
        if (closed) return
        closed = true
        controller.close()
      }
      void run({ send, close }, abort.signal)
        .catch((error: unknown) => {
          send('failure', {
            code: 'internal',
            message: error instanceof Error ? error.message : String(error),
          })
        })
        .finally(close)
    },
    cancel() {
      closed = true
      abort.abort()
    },
  })
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  })
}
