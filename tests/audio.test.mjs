import test from 'node:test'
import assert from 'node:assert/strict'
import { VoiceMeter, analyseVoice } from '../dist/audio.js'

const silent = {level: 0, hz: null, db: -60}
const tone = (hz, rate = 48000, amplitude = 0.5) => Float32Array.from(
  {length: 2 ** Math.ceil(Math.log2(rate * 0.04))},
  (_, i) => amplitude * Math.sin(2 * Math.PI * i * hz / rate)
)

test('reports a bounded RMS level and ignores silence and weak signals', () => {
  assert.deepEqual(analyseVoice(new Float32Array(2048), 48000), silent)
  assert.deepEqual(analyseVoice(new Float32Array(2048).fill(1), 48000), {level: 1, db: 0, hz: null})
  assert.equal(analyseVoice(tone(180, 48000, 0.003), 48000).hz, null)
  const {db, level} = analyseVoice(tone(375), 48000)
  assert.ok(Math.abs(db + 9.031) < 0.001)
  assert.ok(Math.abs(level - 0.8495) < 0.001)
})

test('estimates pitch across input rates and rejects noise and high tones', () => {
  for (const rate of [8000, 16000, 44100, 48000, 96000]) {
    for (const hz of [65, 84, 133, 224, 316, 420, 500]) {
      assert.ok(Math.abs(analyseVoice(tone(hz, rate), rate).hz - hz) <= 1)
    }
  }
  const harmonic = tone(310)
  const voice = tone(155).map((v, i) => v * 0.7 + harmonic[i] + 0.03)
  assert.equal(analyseVoice(voice, 48000).hz, 155)
  assert.equal(analyseVoice(tone(800), 48000).hz, null)
  let seed = 17
  const noise = Float32Array.from({length: 2048}, () => (seed = seed * 16807 % 2147483647) / 2147483647 - 0.5)
  assert.equal(analyseVoice(noise, 48000).hz, null)
})

function mockAudio(t, capture) {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator")
  const previousContext = Object.getOwnPropertyDescriptor(globalThis, "AudioContext")
  const calls = []
  const track = {readyState: 'live', stop: () => calls.push('stop')}
  const stream = {getTracks: () => [track], getAudioTracks: () => [track]}
  class Context {
    state = 'running'
    sampleRate = 48000
    async resume() { calls.push('resume') }
    async close() { calls.push('close') }
    createAnalyser() { return {getFloatTimeDomainData: a => a.set(tone(200))} }
    createMediaStreamSource() {
      return {connect() {}, disconnect: () => calls.push('disconnect')}
    }
  }
  globalThis.AudioContext = Context
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {
    mediaDevices: {getUserMedia(options) {
      calls.push(options)
      return capture ? capture(stream) : Promise.resolve(stream)
    }}
  }})
  t.after(() => {
    delete globalThis.AudioContext
    delete globalThis.navigator
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator)
    if (previousContext) Object.defineProperty(globalThis, "AudioContext", previousContext)
  })
  return {calls, track}
}

test('requests only audio during the click and cleans up once when the track ends', async t => {
  const {calls, track} = mockAudio(t)
  const meter = new VoiceMeter(() => calls.push('ended'))
  const started = meter.start()
  assert.deepEqual(calls, [{audio: true, video: false}, 'resume'])
  assert.equal(await started, true)
  assert.equal(meter.active, true)
  assert.equal(meter.read().hz, 200)
  track.onended()
  meter.stop()
  assert.equal(meter.active, false)
  assert.deepEqual(meter.read(), silent)
  assert.deepEqual(calls.slice(2), ['stop', 'disconnect', 'close', 'ended'])
})

test('denied permission releases the context', async t => {
  const {calls} = mockAudio(t, () => Promise.reject(new DOMException('Denied', 'NotAllowedError')))
  const meter = new VoiceMeter()
  await assert.rejects(meter.start(), {name: 'NotAllowedError'})
  assert.equal(meter.active, false)
  assert.equal(calls.at(-1), 'close')
})

test('stop cancels immediately and releases a stream granted later', async t => {
  let grant
  const {calls} = mockAudio(t, stream => new Promise(resolve => { grant = () => resolve(stream) }))
  const meter = new VoiceMeter(() => assert.fail('intentional stop'))
  const started = meter.start()
  meter.stop()
  await assert.rejects(started, {name: 'AbortError'})
  grant()
  await Promise.resolve()
  assert.equal(meter.active, false)
  assert.deepEqual(calls.slice(2), ['close', 'stop'])
})
