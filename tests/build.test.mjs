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

test('public links share one static preview without game data or runtime cache changes', t=>{
  const dir=mkdtempSync(join(tmpdir(),'love-share-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=join(dir,'source'),out=join(dir,'build')
  cpSync(new URL('../dist/',import.meta.url),source,{recursive:true})
  const files=build(source,out)
  const html=readFileSync(join(out,'index.html'),'utf8').split('</head>')[0]
  const tags=Object.fromEntries(Array.from(html.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]+)"/g),m=>[m[1],m[2]]))
  const home='https://love-lie-detector.pages.dev/'
  const filename='love-lie-detector.jpg'
  assert.equal(tags['og:url'],home)
  assert.equal(tags['og:title'],'Love Lie Detector')
  assert.equal(tags['og:type'],'website')
  assert.equal(tags['twitter:card'],'summary_large_image')
  assert.equal(tags['og:image'],home+files.share+filename)
  assert.equal(tags['og:image:type'],'image/jpeg')
  for(const key of ['title','description','image','image:alt']){
    assert.ok(tags['og:'+key])
    assert.equal(tags['twitter:'+key],tags['og:'+key])
  }
  const jpg=readFileSync(join(out,files.share,filename))
  assert.equal(jpg.readUInt16BE(0),0xffd8)
  assert.ok(jpg.length<250000)
  // Baseline and progressive JPEG frame markers both store height then width.
  const frame=Math.max(jpg.indexOf(Buffer.from([0xff,0xc0])),jpg.indexOf(Buffer.from([0xff,0xc2])))
  assert.ok(frame>0)
  assert.equal(jpg.readUInt16BE(frame+5),Number(tags['og:image:height']))
  assert.equal(jpg.readUInt16BE(frame+7),Number(tags['og:image:width']))
  appendFileSync(join(source,filename),'changed')
  const next=build(source,out)
  assert.notEqual(next.share,files.share)
  assert.deepEqual(next,{...files,share:next.share})
})
