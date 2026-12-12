// Count actual time between tracked frames, including slow CPU inference.
// A lost face resets the previous tick. A frozen stream cannot finish a round.
export function advanceTimer(elapsed, previous, now) {
  if (previous == null || now <= previous || now - previous > 2000) return elapsed
  return Math.min(10000, elapsed + now - previous)
}

// All geometry, including the tilt sign, is in displayed camera coordinates.
// Expression intensities are blendshape values on a 0–100 scale.
export function measure(result, width, height, mirrored = false) {
  const face = result?.faceLandmarks?.[0]
  const categories = result?.faceBlendshapes?.[0]?.categories
  if (!face?.[33] || !face[263] || !categories?.length || !(width > 0 && height > 0)) return null

  const points = face.map(({x, y}) => ({x: mirrored ? 1 - x : x, y}))
  const [left, right] = points[33].x < points[263].x
    ? [points[33], points[263]] : [points[263], points[33]]
  const tilt = Math.atan2((right.y - left.y) * height, (right.x - left.x) * width) * 180 / Math.PI

  const scores = Object.create(null)
  for (const {categoryName, score} of categories) {
    if (Number.isFinite(score)) scores[categoryName] = Math.max(0, Math.min(1, score)) * 100
  }
  const pair = name => (scores[name + 'Left'] + scores[name + 'Right']) / 2
  const values = [
    pair('mouthSmile'),
    100 - pair('eyeBlink'),
    Math.max(pair('browOuterUp'), scores.browInnerUp ?? 0)
  ]
  if (!values.every(Number.isFinite) || !Number.isFinite(tilt)) return null
  return {points, values, tilt, mouth: scores.jawOpen ?? 0}
}

function medianPitch(samples) {
  const pitches = samples.map(s => s.hz).filter(hz => Number.isFinite(hz) && hz > 0).sort((a, b) => a - b)
  if (!pitches.length) return null
  const mid = Math.floor(pitches.length / 2)
  return Math.round((pitches[mid] + pitches[Math.floor((pitches.length - 1) / 2)]) / 2)
}

// Party-game rule only. A 25-point shift from the first-second mean in smile
// or brow lift must last 300 ms in a single direction. Blink, jaw motion,
// tilt and audio never contribute to a verdict. There is no truth inference.
export function summarise(samples) {
  const labels = ['Smile', 'Eye openness', 'Brow lift']
  const first = samples.filter(s => s.t < 1000)
  if (!first.length || !samples.some(s => s.t >= 1000)) return null
  const baseline = labels.map((_, i) => first.reduce((sum, s) => sum + s.values[i], 0) / first.length)
  const peaks = [0, 0, 0]
  const streaks = [null, null, null]
  let strongest = {delta: 0}
  let verdict = 'Truth!'

  for (const {t, values} of samples) {
    for (let i = 0; i < labels.length; i++) {
      peaks[i] = Math.max(peaks[i], values[i])
      if (t < 1000) continue
      const delta = values[i] - baseline[i]
      if (Math.abs(delta) > Math.abs(strongest.delta)) strongest = {delta, i, t}
      if (i === 1) continue
      const direction = Math.sign(delta)
      const previous = streaks[i]
      if (Math.abs(delta) < 25) {
        streaks[i] = null
      } else if (previous?.direction !== direction || t - previous.last > 300) {
        streaks[i] = {direction, start: t, last: t}
      } else {
        previous.last = t
        if (t - previous.start >= 300) verdict = 'Bluff!'
      }
    }
  }

  const {delta, i, t} = strongest
  const change = Math.round(Math.abs(delta))
  const observation = change
    ? `${labels[i]} ${delta > 0 ? 'rose' : 'fell'} ${change} point${change === 1 ? '' : 's'} from the starting average at ${(t / 1000).toFixed(1)}s.`
    : 'All three readings stayed within a point of their starting averages.'
  return {verdict, observation, peaks: peaks.map(Math.round), pitch: medianPitch(samples)}
}
