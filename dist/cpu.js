// CPU-only path for browsers where WebGL texture upload is unavailable.
// Runs the three neural networks in the pinned MediaPipe Face Landmarker bundle.
import {loadLiteRt,loadAndCompile,Tensor} from './vendor/lite/index.js'
import {indices,labels} from './blendshapes.js'

let lite
async function bundle(){
  const res=await fetch(new URL('./vendor/face_landmarker.task',import.meta.url))
  if(!res.ok)throw Error('Face model unavailable')
  return unpack(await res.arrayBuffer())
}
export function unpack(buffer){
  const view=new DataView(buffer)
  const files=new Map()
  // This version has a two-byte prefix and four uncompressed ZIP entries.
  for(let pos=2;view.getUint32(pos,true)===0x04034b50;){
    if(view.getUint16(pos+8,true)!==0)throw Error('Unexpected model format')
    const size=view.getUint32(pos+18,true)
    const length=view.getUint16(pos+26,true)
    const name=new TextDecoder().decode(new Uint8Array(buffer,pos+30,length))
    pos+=30+length+view.getUint16(pos+28,true)
    files.set(name,new Uint8Array(buffer,pos,size))
    pos+=size
    // The archive pads the next data segment to a 4-byte boundary.
    while(pos<buffer.byteLength && view.getUint8(pos)===0)pos++
  }
  return files
}

// The mesh declares a dynamic batch although every concrete shape is for
// one face. LiteRT's WASM backend requires static dimensions. Resolve only
// tensor shape signatures in a private working copy, leaving weights intact.
export function oneFace(bytes){
  const data=bytes.slice()
  const v=new DataView(data.buffer)
  const i32=p=>v.getInt32(p,true)
  const indirect=p=>p+i32(p)
  const field=(table,index)=>{
    const vt=table-i32(table)
    const key=4+index*2
    const offset=key<v.getUint16(vt,true)?v.getUint16(vt+key,true):0
    return offset?indirect(table+offset):0
  }
  const graphs=field(i32(0),2)
  const tensors=field(indirect(graphs+4),0)
  for(let j=0;j<i32(tensors);j++){
    const tensor=indirect(tensors+4+j*4)
    const shape=field(tensor,0),signature=field(tensor,7)
    if(shape&&signature&&i32(signature)>0&&i32(signature+4)===-1&&i32(shape+4)===1){
      v.setInt32(signature+4,1,true)
    }
  }
  return data
}

async function run(model,data,shape){
  const input=new Tensor(data,shape)
  let output
  try{
    output=await model.run(input)
    return output.map(t=>t.toTypedArray().slice())
  }finally{
    input.delete()
    output?.forEach(t=>t.delete())
  }
}
function sampler(side,scale){
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=side
  const ctx=canvas.getContext('2d',{willReadFrequently:true,alpha:false})
  const data=new Float32Array(side*side*3)
  return (video,{cx,cy,size,angle})=>{
    ctx.save()
    ctx.fillStyle='#000';ctx.fillRect(0,0,side,side)
    ctx.translate(side/2,side/2)
    ctx.scale(side/size,side/size)
    ctx.rotate(-angle)
    ctx.drawImage(video,-cx,-cy)
    ctx.restore()
    const pixels=ctx.getImageData(0,0,side,side).data
    const offset=scale===255?0:1
    for(let i=0,k=0;i<pixels.length;i+=4){
      data[k++]=pixels[i]/scale-offset
      data[k++]=pixels[i+1]/scale-offset
      data[k++]=pixels[i+2]/scale-offset
    }
    return data
  }
}

// BlazeFace short range has two anchors per 16×16 cell, then six per 8×8 cell.
function locate(boxes,scores,w,h){
  let best=0
  for(let i=1;i<scores.length;i++)if(scores[i]>scores[best])best=i
  if(scores[best]<.4)return null
  const big=best>=512,cell=Math.floor((big?best-512:best)/(big?6:2))
  const count=big?8:16,step=128/count
  const ox=(cell%count+.5)*step,oy=(Math.floor(cell/count)+.5)*step
  const b=best*16,f=Math.max(w,h)/128
  return {cx:w/2+(ox+boxes[b]-64)*f,cy:h/2+(oy+boxes[b+1]-64)*f,
    size:Math.max(boxes[b+2],boxes[b+3])*f*1.5,
    angle:Math.atan2(boxes[b+7]-boxes[b+5],boxes[b+6]-boxes[b+4])}
}
export async function cpuTracker(){
  lite??=loadLiteRt(new URL('./vendor/lite/litert_wasm_compat_internal.js',import.meta.url).href)
    .catch(e=>{lite=null;throw e})
  // If the model fetch fails first, let the WASM script finish before another
  // engine can start and reuse its temporary global factory.
  const [model,runtime]=await Promise.allSettled([bundle(),lite])
  if(runtime.status==='rejected')throw runtime.reason
  if(model.status==='rejected')throw model.reason
  const files=model.value
  const models=[]
  const close=()=>models.splice(0).forEach(m=>m.delete())
  try{
    for(const name of ['face_detector','face_landmarks_detector','face_blendshapes']){
      const bytes=files.get(name+'.tflite')
      models.push(await loadAndCompile(name==='face_landmarks_detector'?oneFace(bytes):bytes,{accelerator:'wasm'}))
    }
  }catch(e){close();throw e}
  const [detect,mesh,blend]=models
  const whole=sampler(128,127.5),crop=sampler(256,255)
  const features=new Float32Array(indices.length*2)
  return {
    close,
    async detectForVideo(video){
      const w=video.videoWidth||video.width,h=video.videoHeight||video.height
      const boxes=await run(detect,whole(video,{cx:w/2,cy:h/2,size:Math.max(w,h),angle:0}),[1,128,128,3])
      const region=locate(boxes.find(a=>a.length===14336),boxes.find(a=>a.length===896),w,h)
      if(!region||!(region.size>12))return null
      const result=await run(mesh,crop(video,region),[1,256,256,3])
      if(result[1][0]<.4)return null
      const raw=result[0],cos=Math.cos(region.angle)*region.size/256,sin=Math.sin(region.angle)*region.size/256
      const points=Array.from({length:478},(_,i)=>{
        const x=raw[i*3]-128,y=raw[i*3+1]-128
        return {x:(region.cx+x*cos-y*sin)/w,y:(region.cy+x*sin+y*cos)/h}
      })
      indices.forEach((index,i)=>{
        features[i*2]=points[index].x*w
        features[i*2+1]=points[index].y*h
      })
      const [scores]=await run(blend,features,[1,146,2])
      return {faceLandmarks:[points],faceBlendshapes:[{categories:labels.map((categoryName,i)=>({categoryName,score:scores[i]}))}]}
    }
  }
}
