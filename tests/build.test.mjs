import {test} from 'node:test'
import assert from 'node:assert/strict'
import {appendFileSync,cpSync,existsSync,mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {build} from '../scripts/build.mjs'

test('versioned builds cache static files, revalidate HTML, and isolate model downloads from UI edits', t=>{
  const dir=mkdtempSync(join(tmpdir(),'loveround-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=join(dir,'source'),out=join(dir,'build')
  cpSync(new URL('../dist/',import.meta.url),source,{recursive:true})
  const files=build(source,out)
  const read=file=>readFileSync(join(out,file),'utf8')
  const html=read('index.html')
  assert.match(html,/static\/app-[a-f0-9]{20}\/app.js/)
  assert.match(read('_headers'),/\/static\/\*\n  Cache-Control: public, max-age=31536000, immutable/)
  assert.match(read('_headers'),/\n\/\n  Cache-Control: no-cache/)
  assert.deepEqual(JSON.parse(read('_routes.json')).include,['/api/*'])
  for(const [,asset] of html.matchAll(/(?:href|src)="([^"]+)"/g)){
    assert.match(asset,/^\.\/static\//)
    assert.ok(existsSync(join(out,asset)),asset)
  }
  for(const file of readdirSync(join(out,files.app))){
    for(const [,path] of read(files.app+file).matchAll(/['"(](\.{1,2}\/[^'")]+)['")]/g)){
      assert.ok(existsSync(join(out,files.app,path)),file+' references '+path)
    }
  }
  for(const file of [files.vision+'wasm/vision_wasm_internal.wasm',files.vision+'wasm/vision_wasm_nosimd_internal.wasm',
    files.lite+'litert_wasm_compat_internal.wasm',files.model+'face_landmarker.task'])assert.ok(existsSync(join(out,file)))
  assert.deepEqual(build(source,out),files)
  appendFileSync(join(source,'style.css'),'\n/* new release */')
  const updated=build(source,out)
  assert.notEqual(updated.app,files.app)
  for(const k of ['model','vision','lite','assets'])assert.equal(updated[k],files[k])
  appendFileSync(join(source,'vendor/face_landmarker.task'),'changed')
  const next=build(source,out)
  assert.notEqual(next.model,files.model)
  assert.notEqual(next.app,updated.app)
  assert.equal(next.vision,files.vision)
  assert.equal(next.lite,files.lite)
})
