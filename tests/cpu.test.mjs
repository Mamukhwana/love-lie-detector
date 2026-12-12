import {unpack,oneFace} from '../dist/cpu.js'
import {indices,labels} from '../dist/blendshapes.js'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
test('CPU model loader reads all three neural networks and landmark mappings',()=>{
  const bytes=readFileSync(new URL('../dist/vendor/face_landmarker.task',import.meta.url))
  const data=unpack(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length))
  for(const name of ['face_detector','face_landmarks_detector','face_blendshapes']){
    const model=data.get(name+'.tflite')
    assert.equal(new TextDecoder().decode(model.slice(4,8)),'TFL3')
  }
  const mesh=data.get('face_landmarks_detector.tflite')
  const single=oneFace(mesh)
  assert.equal(single.length,mesh.length)
  assert.equal(single.filter((v,i)=>v!==mesh[i]).length,221*4)
  assert.deepEqual(oneFace(single),single)
  assert.equal(indices.length,146)
  assert.equal(labels.length,52)
  assert.ok(indices.every(i=>i>=0&&i<478))
})
