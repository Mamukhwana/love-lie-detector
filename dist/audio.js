// Estimate the fundamental from periodicity in one short time-domain window.
// Skipping samples bounds the work at high input sample rates.
function fundamental(samples, rate, mean) {
  const step = Math.max(1, Math.floor(rate / 8000))
  const max = Math.min(Math.ceil(rate / step / 65) + 1, Math.floor(samples.length / step / 2))
  const correlation = new Float32Array(max + 1)
  correlation[0] = 1
  let best = 0
  for (let lag = 1; lag <= max; lag++) {
    let product = 0, energy = 0
    for (let i = 0, j = lag * step; j < samples.length; i += step, j += step) {
      const a = samples[i] - mean, b = samples[j] - mean
      product += a * b
      energy += a * a + b * b
    }
    correlation[lag] = energy ? 2 * product / energy : 0
    if (lag > 1 && correlation[lag - 1] > correlation[lag - 2] && correlation[lag - 1] >= correlation[lag]) {
      best = Math.max(best, correlation[lag - 1])
    }
  }

  // Prefer the first strong peak to avoid favouring multiples of the period.
  const threshold = Math.max(0.72, best * 0.9)
  for (let i = 1; i < max; i++) {
    const left = correlation[i - 1], centre = correlation[i], right = correlation[i + 1]
    if (centre < threshold || centre <= left || centre < right) continue
    const offset = 0.5 * (left - right) / (left - 2 * centre + right)
    const hz = Math.round(rate / (step * (i + offset)))
    return hz >= 65 && hz <= 500 ? hz : null
  }
  return null
}

const silent = () => ({level: 0, hz: null, db: -60})

export function analyseVoice(samples, sampleRate) {
  if (!samples.length) return silent()
  let squares = 0, sum = 0
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i]
    squares += samples[i] * samples[i]
  }
  const db = Math.min(0, Math.max(-60, 10 * Math.log10(squares / samples.length)))
  const hz = db < -46 ? null : fundamental(samples, sampleRate, sum / samples.length)
  return {level: (db + 60) / 60, hz, db}
}

function release(stream) {
  for (const track of stream.getTracks()) {
    track.onended = null
    track.stop()
  }
}

export class VoiceMeter {
  constructor(onEnded) {
    this.onEnded = onEnded
    this.session = null
  }

  get active() {
    return !!this.session?.buffer
  }

  async start() {
    this.stop()
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext
    const media = globalThis.navigator?.mediaDevices
    if (!Context || !media?.getUserMedia) {
      throw new DOMException('Microphone access is unavailable in this browser.', 'NotSupportedError')
    }

    const session = {context: new Context()}
    this.session = session
    const {context} = session
    const cancelled = () => new DOMException('Voice tracking stopped.', 'AbortError')
    try {
      // Request both in the original click, before yielding user activation.
      const capture = media.getUserMedia({audio: true, video: false}).then(stream => {
        if (this.session !== session) return release(stream)
        session.stream = stream
        const track = stream.getAudioTracks()[0]
        if (!track || track.readyState === 'ended') throw new DOMException('No microphone.', 'NotFoundError')
        track.onended = () => {
          if (this.session !== session) return
          this.stop()
          this.onEnded?.()
        }
      })
      const ready = Promise.all([capture, context.resume()])
      const stopped = new Promise((_, reject) => { session.cancel = () => reject(cancelled()) })
      await Promise.race([ready, stopped])
      if (this.session !== session) throw cancelled()
      session.cancel = null
      session.source = context.createMediaStreamSource(session.stream)
      session.analyser = context.createAnalyser()
      session.analyser.fftSize = 2 ** Math.ceil(Math.log2(context.sampleRate * 0.04))
      session.source.connect(session.analyser) // Never route microphone audio to speakers.
      session.buffer = new Float32Array(session.analyser.fftSize)
      return true
    } catch (error) {
      if (this.session === session) this.stop()
      throw error
    }
  }

  read() {
    const s = this.session
    if (!s?.buffer || s.context.state !== 'running') return silent()
    s.analyser.getFloatTimeDomainData(s.buffer)
    return analyseVoice(s.buffer, s.context.sampleRate)
  }

  stop() {
    const s = this.session
    if (!s) return
    this.session = null
    s.cancel?.()
    if (s.stream) release(s.stream)
    s.source?.disconnect()
    s.context.close().catch(() => {})
  }
}
