// Dependency-free Pages build. Keep each runtime next to its own WASM files.
// Only files with a content fingerprint are eligible for long-term caching.
import {createHash} from 'node:crypto'
import {mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../',import.meta.url))

export function build(source=join(root,'dist'), output=join(root,'build')) {
  const read = name => readFileSync(join(source,name))
  const list = name => readdirSync(join(source,name)).sort()
  function write(name, bytes) {
    const target = join(output,name)
    mkdirSync(join(target,'..'), {recursive:true})
    writeFileSync(target,bytes)
  }
  function group(name, filenames, prefix='', transform=bytes=>bytes) {
    const hash = createHash('sha256')
    const files = filenames.map(path=>{
      const bytes = Buffer.from(transform(read(prefix+path)))
      hash.update(JSON.stringify([path,bytes.length])).update(bytes)
      return [path,bytes]
    })
    const path = 'static/'+name+'-'+hash.digest('hex').slice(0,20)+'/'
    for(const [file,bytes] of files)write(path+file,bytes)
    return path
  }

  const assets = group('assets',list('assets'),'assets/')
  // Changing the social card should not invalidate the app or its assets.
  const card = 'love-lie-detector.jpg'
  const share = group('share',[card])
  const model = group('model',['face_landmarker.task'],'vendor/')
  const vision = group('vision',['vision_bundle.mjs','vision_bundle.mjs.map',
    ...list('vendor/wasm').map(file=>'wasm/'+file)],'vendor/')
  const lite = group('lite',list('vendor/lite'),'vendor/lite/')
  // Module-to-module imports stay relative. Changes in an imported asset
  // change the app fingerprint, but UI changes never invalidate a model.
  function replacePaths(bytes,base) {
    return bytes.toString()
      .replaceAll('./vendor/face_landmarker.task',base+model+'face_landmarker.task')
      .replaceAll('./vendor/lite/',base+lite)
      .replaceAll('./vendor/',base+vision)
      .replaceAll('./assets/',base+assets)
  }
  const app = group('app',list('').filter(n=>/\.(js|css)$/.test(n)),'',
    bytes=>replacePaths(bytes,'../../'))
  for(const page of ['index.html','admin.html','metrics-frame.html']){
    const html = replacePaths(read(page),'./')
    .replaceAll('/'+card,'/'+share+card)
    .replace(/(src|href)="\.\/([\w.-]+\.(?:js|css))(?:\?[^"]*)?"/g,'$1="./'+app+'$2"')
    write(page,html)
  }
  for(const name of ['_headers','_routes.json','vendor/NOTICE.txt','vendor/LICENSE-APACHE-2.0.txt'])write(name,read(name))
  // Missing files must not fall back to a cacheable HTML shell.
  write('static/404.html','<!doctype html><title>File not found</title><a href="/">Reload Love Lie Detector</a>')
  return {app,assets,model,vision,lite,share}
}

if(process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log('Built Cloudflare Pages assets',build())
}
