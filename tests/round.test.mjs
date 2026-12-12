import test from 'node:test'
import assert from 'node:assert/strict'
import {measure, summarise} from '../dist/round.js'

function face() {
  const points = Array.from({length: 478}, () => ({x: 0.5, y: 0.5}))
  points[33] = {x: 0.375, y: 0.25}
  points[263] = {x: 0.625, y: 0.75}
  const categories = Object.entries({
    mouthSmileLeft: 0.4, mouthSmileRight: 0.8,
    eyeBlinkLeft: 0.1, eyeBlinkRight: 0.3,
    browOuterUpLeft: 0.2, browOuterUpRight: 0.5,
    browInnerUp: 0.42, jawOpen: 0.33
  }).map(([categoryName, score]) => ({categoryName, score}))
  return {faceLandmarks: [points], faceBlendshapes: [{categories}]}
}

test('mirrors the overlay and tilt without changing the original or the expression intensities', () => {
  const result = face()
  const normal = measure(result, 1280, 640, false)
  const mirror = measure(result, 1280, 640, true)
  assert.deepEqual(normal.values, [60, 80, 42])
  assert.deepEqual(mirror.values, normal.values)
  assert.equal(mirror.mouth, 33)
  assert.equal(normal.tilt, 45)
  assert.equal(mirror.tilt, -45)
  assert.equal(mirror.points[33].x, 0.625)
  assert.equal(result.faceLandmarks[0][33].x, 0.375)
})

test('no readings for a missing face, invalid video dimensions or missing blendshape data', () => {
  assert.equal(measure(null, 100, 100), null)
  assert.equal(measure({faceLandmarks: []}, 100, 100), null)
  assert.equal(measure(face(), 100, 0), null)
  const result = face()
  result.faceBlendshapes[0].categories.shift()
  assert.equal(measure(result, 100, 100), null)
})

const sample = (t, smile = 40, eyes = 80, brow = 50, hz = null) => ({t, values: [smile, eyes, brow], hz})
const first = [sample(0, 30), sample(500, 50)]
const score = (...rest) => summarise([...first, ...rest])

test('accepts exactly 25 points for 300 ms, including a decrease in brow lift', () => {
  const s = score(sample(1000, 65), sample(1300, 65), sample(1400, 77.8))
  assert.equal(s.verdict, 'Bluff!')
  assert.match(s.observation, /Smile rose 38 points .* 1.4s/)
  assert.deepEqual(s.peaks, [78, 80, 50])
  assert.equal(s.pitch, null)
  assert.equal(score(sample(1000, 40, 80, 25), sample(1300, 40, 80, 25)).verdict, 'Bluff!')
})

test('does not join brief, interrupted, opposite or widely separated expression changes', () => {
  assert.equal(score(sample(1000, 65), sample(1299, 65)).verdict, 'Truth!')
  assert.equal(score(sample(1000, 65), sample(1150, 64.9), sample(1300, 65)).verdict, 'Truth!')
  assert.equal(score(sample(1000, 65), sample(1300, 15)).verdict, 'Truth!')
  assert.equal(score(sample(1000, 65), sample(1800, 65)).verdict, 'Truth!')
})

test('eye closure, tilt, jaw and sound never affect the game verdict', () => {
  const response = [200, 170, 120, 330].map((hz, i) =>
    ({...sample(1000 + i * 100, 40, 0, 50, hz), tilt: 45, mouth: 100, level: 1}))
  const s = score(...response)
  assert.equal(s.verdict, 'Truth!')
  assert.equal(s.pitch, 185)
  assert.match(s.observation, /Eye openness fell 80 points .* 1.0s/)
})

test('incomplete rounds give no verdict and no changes give an accurate observation', () => {
  assert.equal(summarise([]), null)
  assert.equal(summarise(first), null)
  assert.equal(summarise([sample(1000)]), null)
  assert.match(score(sample(1500)).observation, /within a point/)
})

test('the round timer counts slow frames, pauses on face loss and skips camera stalls', async () => {
  const {advanceTimer} = await import('../dist/round.js')
  let elapsed = 0
  for (let now = 800; now <= 8000; now += 800) elapsed = advanceTimer(elapsed, now-800, now)
  assert.equal(elapsed, 8000)
  assert.equal(advanceTimer(elapsed, null, 12500), 8000)
  assert.equal(advanceTimer(elapsed, 8000, 12500), 8000)
  assert.equal(advanceTimer(9800, 12500, 13000), 10000)
})
