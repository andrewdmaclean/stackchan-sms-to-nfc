import Timer from 'timer'
import twilioRootCA from 'vendor/amazon-root-ca1'

const failure = (kind, message, cause) => {
  const error = new Error(message)
  error.kind = kind
  if (cause?.code !== undefined) error.code = cause.code
  return error
}

// Same ECMA-419 HTTPS API and trust anchor as the host. Closing and late callbacks need
// special care: HTTPClient cannot cancel an in-progress DNS lookup, and TLS callbacks
// must unwind before their client/socket is closed.
export function createPost(config) {
  return (path, data) => new Promise((resolve, reject) => {
    let client, timeout, finished = false, status = 0, offset = 0, length = 0
    const body = ArrayBuffer.fromString(JSON.stringify(data))
    const response = new Uint8Array(2048)
    const closeLater = connection => {
      if (connection) Timer.set(() => { try { connection.close() } catch {} }, 0)
    }
    const finish = (error, value) => {
      if (finished) return
      finished = true
      if (timeout !== undefined) Timer.clear(timeout)
      const connection = client
      client = undefined
      closeLater(connection)
      if (error) reject(error)
      else resolve(value)
    }
    const transportFailed = cause => finish(failure('network', cause?.message || 'Backend connection failed', cause))
    try {
      const network = device.network.https.client
      const socket = { ...network.socket, tls: { ...network.socket?.tls, ca: twilioRootCA } }
      // The TLS implementation executes inside TCP's callbacks. Route a verification or
      // processing exception back through HTTP's error callback rather than letting it escape.
      const TCP = network.socket?.TCP
      if (typeof TCP?.io === 'function') {
        socket.TCP = { ...TCP, io: class extends TCP.io {
          constructor(options) {
            const guarded = { ...options }
            for (const name of ['onReadable', 'onWritable']) guarded[name] = function (...args) {
              if (finished) return
              try { return options[name]?.apply(this, args) }
              catch (error) { options.onError?.call(this, error) }
            }
            super(guarded)
          }
        } }
      }
      let dns = network.dns
      if (typeof dns?.io === 'function') {
        const Resolver = dns.io
        dns = { ...dns, io: class extends Resolver {
          resolve(request) {
            if (finished) return
            const guarded = { ...request }
            for (const name of ['onResolved', 'onError']) guarded[name] = function (...args) {
              if (!finished) return request[name]?.apply(this, args)
            }
            return super.resolve(guarded)
          }
        } }
      }
      timeout = Timer.set(() => finish(failure('network', 'Backend request timed out')), 10000)
      const connection = new network.io({ ...network, ...(dns && { dns }), socket, host: config.host, port: 443, onError: transportFailed })
      if (finished) { closeLater(connection); return }
      client = connection
      client.request({
        method: 'POST', path,
        headers: new Map([['content-type', 'application/json'], ['content-length', String(body.byteLength)],
          ['authorization', `Bearer ${config.token}`], ['connection', 'close']]),
        onHeaders(code) { if (!finished) status = code },
        onWritable(count) {
          if (finished) return
          try {
            const use = Math.min(count, body.byteLength - offset)
            if (use > 0) { this.write(new DataView(body, offset, use)); offset += use }
          } catch (error) { transportFailed(error) }
        },
        onReadable(count) {
          if (finished || !count) return
          if (count > response.byteLength - length) return finish(failure('protocol', 'Backend response too large'))
          try {
            const chunk = this.read(count)
            if (!chunk || chunk.byteLength !== count) throw new Error('Incomplete backend response')
            response.set(new Uint8Array(chunk), length)
            length += chunk.byteLength
          } catch (error) { transportFailed(error) }
        },
        onDone(error) {
          if (finished) return
          if (error) return transportFailed(error)
          let reply
          try { reply = JSON.parse(String.fromArrayBuffer(response.buffer.slice(0, length))) } catch {}
          if (status !== 200) {
            const rejected = failure('http', reply?.error || `HTTP ${status}`)
            rejected.status = status
            return finish(rejected)
          }
          if (reply === undefined) return finish(failure('protocol', 'Invalid backend response'))
          finish(null, reply)
        },
      })
    } catch (error) { transportFailed(error) }
  })
}
