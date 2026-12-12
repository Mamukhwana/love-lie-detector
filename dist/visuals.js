const byId=id=>document.getElementById(id)
const [pink,lilac,aqua]=['#ff699a','#bf9bff','#60e2d0']
const accent=[pink,lilac,aqua]
const overlay=byId('overlay')
const readings=[...document.querySelectorAll('.reading')]
const clamp=(a,l,h)=>Math.max(l,Math.min(h,a))
const span=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y)
const eye1=[33,160,159,158,133,153,145,144,33]
const eye2=[362,385,386,387,263,373,374,380,362]
const lip=[61,40,37,0,267,270,291,405,314,17,84,181,61]
const brow1=[70,63,105,66,107],brow2=[336,296,334,293,300]
const oval=[10,109,67,103,54,127,234,93,132,172,136,150,148,152,377,379,365,397,361,323,454,356,284,332,297,338,10]
function context(canvas){
  const dpr=Math.min(window.devicePixelRatio||1,2)
  const w=canvas.clientWidth,h=canvas.clientHeight
  if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
    canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr)
  }
  const ctx=canvas.getContext('2d')
  ctx.setTransform(dpr,0,0,dpr,0,0)
  ctx.clearRect(0,0,w,h)
  return {ctx,w,h}
}
function line(c,pts,colour,width=1){
  c.beginPath()
  pts.forEach(p=>c.lineTo(p.x,p.y))
  c.strokeStyle=colour;c.lineWidth=width;c.stroke()
}
function dot(c,p,r,colour){
  c.beginPath();c.arc(p.x,p.y,r,0,Math.PI*2);c.fillStyle=colour;c.fill()
}
function guide(c,pts,indices,colour,small){
  const path=indices.map(i=>pts[i])
  line(c,path,colour+'ac',small?.85:1.15)
  for(const p of path){
    dot(c,p,small?1.65:2.1,'#10081288')
    dot(c,p,small?1.25:1.58,colour)
  }
}
function annotation(c,p,text,colour,dir,dy,edge,w,h){
  const sz=w<510?11:12
  c.font='600 '+sz+'px DM, sans-serif'
  const width=Math.ceil(c.measureText(text).width)+21
  const x=clamp(edge+(dir<0?-width:0),9,w-width-9)
  const y=clamp(p.y+dy,58,h-83)
  const end=x+(dir<0?width:0)
  if((end-p.x)*dir<28||h<235)return
  const bend=end-dir*Math.min(31,Math.abs(p.x-end)*.38)
  line(c,[p,{x:bend,y},{x:end,y}],colour+'cc')
  dot(c,p,6,colour+'3d');dot(c,p,3.1,colour);dot(c,p,1.5,'#fff')
  c.beginPath()
  if(c.roundRect)c.roundRect(x+.5,y-12,width-1,24,6)
  else c.rect(x+.5,y-12,width-1,24)
  c.fillStyle='#0a0911c9';c.fill();c.strokeStyle=colour+'70';c.lineWidth=1;c.stroke()
  c.textBaseline='middle';c.textAlign='center';c.fillStyle=colour
  c.fillText(text,x+width/2,y+.5)
}
function marks(points,width,height){
  const {ctx:c,w,h}=context(overlay)
  if(!points||!w)return
  const s=Math.max(w/width,h/height)
  const pts=points.map(p=>({x:w/2+(p.x-.5)*width*s,y:h/2+(p.y-.5)*height*s}))
  const l=Math.min(pts[234].x,pts[454].x),r=Math.max(pts[234].x,pts[454].x),size=r-l
  const x1=l-size*.105,x2=r+size*.105
  const y1=pts[10].y-size*.125,y2=pts[152].y+size*.058
  c.lineJoin='round';c.lineCap='round'
  for (const [x,a] of [[x1,1],[x2,-1]])for(const [y,b] of [[y1,1],[y2,-1]]){
    const len=clamp(size*.095,11,25)
    c.beginPath();c.moveTo(x+a*len,y);c.lineTo(x+5*a,y);c.quadraticCurveTo(x,y,x,y+5*b);c.lineTo(x,y+len*b)
    c.lineWidth=2;c.strokeStyle='#ff94b7ed';c.stroke()
  }
  line(c,oval.map(i=>pts[i]),'#fff8fb4a',.85)
  for(const i of [...oval,6,5,1,98,327,205,425,50,280,108,337,151,9])dot(c,pts[i],1.35,'#fff7')
  for(const indices of [brow1,brow2])guide(c,pts,indices,aqua,w<510)
  for(const indices of [eye1,eye2])guide(c,pts,indices,lilac,w<510)
  guide(c,pts,lip,'#ff8ab1',w<510)
  const sides=(ia,ib)=>pts[ia].x<pts[ib].x?[pts[ia],pts[ib]]:[pts[ib],pts[ia]]
  const gap=clamp(size*.36,38,114)
  annotation(c,sides(70,300)[0],'Brows',aqua,-1,-size*.19,l-gap,w,h)
  annotation(c,sides(33,263)[1],'Eyes',lilac,1,-size*.10,r+gap,w,h)
  annotation(c,sides(61,291)[0],'Mouth','#ff8ab1',-1,size*.12,l-gap,w,h)
}
function closeup(canvas,part,source,pts,sw,sh,mirrored,show){
  const {ctx:c,w,h}=context(canvas)
  if(!pts||!w||!sw)return
  const eyes=part==='eyes'
  const a=pts[eyes?33:61],b=pts[eyes?263:291]
  const cx=(a.x+b.x)*.5*sw
  const cy=eyes?(a.y+b.y)*.5*sh:(pts[13].y+pts[14].y)*.5*sh
  const width=Math.max(8,span({x:a.x*sw,y:a.y*sh},{x:b.x*sw,y:b.y*sh})*(eyes?1.44:1.87))
  const scale=w/width,dx=w/2-cx*scale,dy=h*.44-cy*scale
  c.save()
  if(mirrored){c.translate(w,0);c.scale(-1,1)}
  c.drawImage(source,mirrored?w-dx-sw*scale:dx,dy,sw*scale,sh*scale)
  c.restore()
  if(!show)return
  const view=pts.map(({x,y})=>({x:x*sw*scale+dx,y:y*sh*scale+dy}))
  if(eyes) {
    for(const id of [468,473]){
      const p=view[id]
      c.strokeStyle=lilac+'ba';c.lineWidth=1
      c.beginPath();c.arc(p.x,p.y,span(view[468],view[473])*.083,0,Math.PI*2);c.stroke()
      dot(c,p,2,lilac)
    }
    line(c,[view[468],view[473]],lilac+'80',.75)
  }else guide(c,view,lip,'#ff8ab1',w<235)
}
export function face(source,reading,mirrored,show){
  const sw=source.videoWidth||source.naturalWidth,sh=source.videoHeight||source.naturalHeight
  if(!sw||!sh)reading=null
  const pts=reading?.points
  marks(show?pts:null,sw,sh)
  const zoom=byId('zoom')
  for(const part of ['eyes','mouth']){
    const node=byId(part)
    closeup(node,part,source,pts,sw,sh,mirrored,show)
    node.parentNode.disabled=!pts
    if(zoom?.dataset.part===part)closeup(zoom,part,source,pts,sw,sh,mirrored,show)
  }
  byId('deg').textContent=reading?Math.round(reading.tilt)+'°':'—'
  readings.forEach((el,i)=>el.lastElementChild.textContent=reading?Math.round(reading.values[i])+'%':'—')
}
export function sparks(history){
  readings.forEach((el,i)=>{
    const {ctx:c,w,h}=context(el.querySelector('canvas'))
    if(!w)return
    const data=history.slice(-64)
    const coords=data.map((row,j)=>({x:2+(w-6)*(j+64-data.length)/63,y:4+(h-8)*(1-row.values[i]/100)}))
    if(!coords.length)return
    if(coords.length===1)coords.unshift({x:2,y:coords[0].y})
    c.beginPath();c.lineJoin='round';c.lineCap='round'
    coords.forEach(p=>c.lineTo(p.x,p.y))
    c.strokeStyle=accent[i];c.lineWidth=1.6;c.stroke()
    const last=coords.at(-1)
    c.lineTo(last.x,h);c.lineTo(coords[0].x,h);c.closePath()
    const grad=c.createLinearGradient(0,0,0,h)
    grad.addColorStop(0,accent[i]+'54');grad.addColorStop(1,accent[i]+'00')
    c.fillStyle=grad;c.fill()
    dot(c,last,2.3,accent[i])
  })
}
export function timeline(samples,time,preview,voice){
  const {ctx:c,w,h}=context(byId('wave'))
  if(!w)return
  for(let i=0;i<=10;i++){
    const x=Math.round(i*w/10)+.5
    line(c,[{x,y:0},{x,y:h}],'#ffffff10')
  }
  const n=Math.floor(w/(w>550?4:3)),dx=w/n
  c.lineCap='round'
  const bins=new Float32Array(n)
  for(const s of samples){
    const i=clamp(Math.floor(n*s.t/10000),0,n-1)
    const v=voice?s.level:s.motion
    bins[i]=Math.max(bins[i],v||0)
  }
  const last=Math.min(n-1,Math.floor(time*n/10000))
  for(let i=0;i<n;i++){
    const x=i*dx+dx/2
    let amount=bins[i]
    if(!amount&&i<last&&i>0)amount=(bins[i-1]+bins[i+1])*.48
    const dy=Math.max(.6,(h-6)/2*amount)
    const col=preview||i<=last?pink:'#58545f'
    line(c,[{x,y:h/2-dy},{x,y:h/2+dy}],col,w>550?2:1.65)
  }
  if(!preview&&time>0){
    const x=Math.min(w-3,Math.max(3,w*time/10000))
    line(c,[{x,y:0},{x,y:h}],'#fff',1.35);dot(c,{x,y:3},3,'#fff')
  }
}
