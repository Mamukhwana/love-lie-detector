import * as exchange from './exchange.js'

const limit = 48 * 1024
const interval = 125
const fits = (w,h) => w > 0 && h > 0 && Math.max(w,h) <= 320 && Math.min(w,h) <= 240

async function decodeJpeg(bytes) {
  const raw = new Uint8Array(bytes)
  if (raw[0] !== 255 || raw[1] !== 216) throw Error('Invalid video frame')
  const blob = new Blob([bytes], {type:'image/jpeg'})
  if (globalThis.createImageBitmap) return createImageBitmap(blob)
  const image = new Image()
  const url = URL.createObjectURL(blob)
  try {
    image.src = url
    await image.decode()
    return image
  } finally { URL.revokeObjectURL(url) }
}

// Host video only. The caller owns the original camera and peer connection.
// Drop frames under pressure instead of queuing a recording or delaying playback.
export function startRelay({role, link, id, stream, video, onFrame, onError}, access=exchange.relayAccess) {
  const host = role === 'host'
  let ws, key, timer, deadline, canvas, ctx
  let stopped = false, first = true, decoding = false

  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    clearTimeout(deadline)
    document.removeEventListener('visibilitychange', visibility)
    if (ws) {
      ws.onmessage = ws.onopen = ws.onerror = ws.onclose = null
      ws.close()
    }
    if (canvas) {
      canvas.remove()
      canvas.width = canvas.height = 0
    }
    key = null
  }
  function fail() {
    if (stopped) return
    stop()
    onError()
  }
  function watchdog() {
    clearTimeout(deadline)
    if (!stopped && !document.hidden) deadline = setTimeout(fail, 25000)
  }
  function frameReady() {
    watchdog()
    if (first) { first = false; onFrame() }
  }
  function visibility() {
    clearTimeout(timer)
    watchdog()
    if (host && !document.hidden && ws?.readyState === 1 && !encoding) send()
  }
  function size(w,h) {
    if (canvas.width === w && canvas.height === h) return
    canvas.width = w
    canvas.height = h
  }

  let encoding = false
  async function send() {
    if (stopped || document.hidden || encoding) return
    encoding = true
    const started = performance.now()
    try {
      if (video.srcObject !== stream || stream.getVideoTracks()[0]?.readyState !== 'live') return fail()
      const {videoWidth:w,videoHeight:h} = video
      if (video.readyState < 2 || !w || !h || ws.bufferedAmount > limit) return
      const scale = Math.min(1, 320/Math.max(w,h), 240/Math.min(w,h))
      size(Math.max(1, Math.floor(w*scale)), Math.max(1, Math.floor(h*scale)))
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .6))
      if (stopped || document.hidden) return
      if (jpeg?.type !== 'image/jpeg') return fail()
      if (jpeg.size + 28 > limit) return
      const bytes = await jpeg.arrayBuffer()
      if (stopped || document.hidden) return
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const cipher = await crypto.subtle.encrypt({name:'AES-GCM',iv}, key, bytes)
      if (stopped || document.hidden || ws.readyState !== 1 || ws.bufferedAmount > limit) return
      const frame = new Uint8Array(12 + cipher.byteLength)
      frame.set(iv)
      frame.set(new Uint8Array(cipher), 12)
      if (frame.byteLength > limit) return
      ws.send(frame.buffer)
      frameReady()
    } catch { fail() }
    finally {
      encoding = false
      if (!stopped && !document.hidden)
        timer = setTimeout(send, Math.max(0, Math.ceil(interval - (performance.now() - started))))
    }
  }

  async function receive({data}) {
    if (stopped || decoding || document.hidden) return
    if (!(data instanceof ArrayBuffer) || data.byteLength <= 28 || data.byteLength > limit) return fail()
    decoding = true
    let image
    try {
      const iv = new Uint8Array(data, 0, 12)
      const plain = await crypto.subtle.decrypt({name:'AES-GCM',iv}, key, new Uint8Array(data,12))
      if (stopped || document.hidden) return
      image = await decodeJpeg(plain)
      if (stopped || document.hidden) return
      if (!fits(image.width, image.height)) return fail()
      size(image.width, image.height)
      ctx.drawImage(image, 0, 0)
      if (!canvas.parentNode) video.after(canvas)
      frameReady()
    } catch { fail() }
    finally { image?.close?.(); decoding = false }
  }

  async function start() {
    if (!host && role !== 'guest') return fail()
    const grant = await access(link, id)
    if (stopped) return
    key = grant.key
    const url = new URL('/api/live', location.origin)
    if (url.protocol === 'https:') url.protocol = 'wss:'
    else if (['localhost','127.0.0.1','[::1]'].includes(url.hostname)) url.protocol = 'ws:'
    else return fail()
    canvas = document.createElement('canvas')
    if (!host) {
      canvas.className = 'live-relay'
      Object.assign(canvas.style, {position:'absolute', inset:'0', width:'100%', height:'100%',
        objectFit:'cover', borderRadius:'inherit', pointerEvents:'none'})
    }
    ctx = canvas.getContext('2d', {alpha:false})
    if (!ctx) return fail()
    ws = new WebSocket(url.href, [grant.protocol])
    ws.binaryType = 'arraybuffer'
    ws.onclose = ws.onerror = fail
    ws.onopen = () => {
      watchdog()
      if (host) send()
    }
    if (!host) ws.onmessage = receive
  }

  document.addEventListener('visibilitychange', visibility)
  watchdog()
  start().catch(fail)
  return {stop}
}
