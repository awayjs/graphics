// Run after npm run build: node tests/stroke-tess-diff.cjs
const pathModule = require('path');
globalThis.window = globalThis;
globalThis.self = globalThis;
const root = process.argv[2] && !process.argv[2].startsWith('--') ? pathModule.resolve(process.argv[2]) : pathModule.resolve(__dirname, '..');
const g = require(root + '/bundle/awayjs-graphics.umd.js');
const { LineScaleMode } = require(require.resolve('@awayjs/renderer', { paths: [root] }));
const F = g.GraphicsFactoryStrokes;
const P = g.StrokeTessProvider;
let seed = 1234567;
function rand() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }

const groups = [];
function add(group, name, contours, opts = {}) {
  let gr = groups.find(x => x.name === group);
  if (!gr) { gr = {name: group, cases: []}; groups.push(gr); }
  const stroke = {
    half_thickness: opts.thickness === undefined ? 3.3 : opts.thickness,
    capstyle: opts.cap === undefined ? 1 : opts.cap,
    jointstyle: opts.joint === undefined ? 0 : opts.joint,
    miterLimit: opts.miter === undefined ? 3 : opts.miter,
  };
  gr.cases.push({name, path: {_positions: contours, stroke, prepare() {}}});
}
function all(group, name, contours) {
  for (let cap = 0; cap < 3; cap++) for (let joint = 0; joint < 3; joint++) {
    add(group, name + ' c' + cap + ' j' + joint, contours, {cap, joint});
  }
}

const basic = [
 [[0,0,50,0,100,0,150,0]],
 [[0,0,100,0,0,0,100,0]],
 [[0,0,100,0,0,2]],
 [[0,0,100,0,200,0.5]],
 [[10,10,110,10,110,110,10,110,10,10]],
 [[0,0,100,5,20,30,0,0]],
 [[10,10,10,10,10.0001,10.0001,50,50,50,50]],
 [[0,0,40,0,40,40],[100,100,140,100,140,140,100,100]],
 [[5,5]],
 [],
 [[1,1,1,1]],
 [[0,0,100,0,10,0,10,50]],
];
basic.forEach((c,i)=>all('basic','basic'+i,c));
for (let n=0;n<2;n++) {
 const p=new g.GraphicsPath();
 p.moveTo(0,0); p.curveTo(50,-80,100,0); p.cubicCurveTo(130,80,170,-80,200,0);
 if(n) p.lineTo(0,0);
 p.prepare();
 all('curves','curve'+n,p._positions);
}
for(let i=0;i<500;i++){
 const contours=[];
 const nc=1+i%3;
 for(let c=0;c<nc;c++){
   let x=(rand()-.5)*1000,y=(rand()-.5)*1000;
   const d=[x,y];
   const sx=x,sy=y;
   const segs=1+Math.floor(rand()*15);
   for(let s=0;s<segs;s++){x+=(rand()-.5)*150;y+=(rand()-.5)*150;d.push(x,y);}
   if(rand()<.5)d.push(sx,sy);
   contours.push(d);
 }
 const th=i%20===0?0:i%37===0?100000:.1+rand()*15;
 add('random','rand'+i,contours,{cap:i%3,joint:Math.floor(i/3)%3,thickness:th,miter:.5+rand()*10});
}
const reversals=[
 [7.6309,161.2707,-17.5760,132.0091,7.6309,161.2707],
 [0,0,100,.5,0,0],
 [198.552,11.807,76.813,6.051,198.552,11.807],
 [0,0,100,0,0,0],
 [0,0,0,100,0,0],
 [10,10,-30,-30,10,10],
];
for(let i=0;i<150;i++){
 const x=(rand()-.5)*400,y=(rand()-.5)*400;
 const x2=x+(rand()-.5)*200,y2=y+(rand()-.5)*200;
 if(i%3===0) reversals.push([x,y,x2,y2,x,y,x2,y2,x,y]);
 else if(i%3===1) reversals.push([x,y,x2,y2,x,y,(x+x2)/2,(y+y2)/2,x,y]);
 else reversals.push([x,y,x2,y2,x,y]);
}
reversals.forEach((c,i)=>{
 if(i<6) all('reversals','reversal'+i,[c]);
 else add('reversals','reversal'+i,[c],{cap:i%3,joint:Math.floor(i/3)%3,thickness:.5+rand()*10});
});
all('nan','nan0',[[0,0,50,NaN,100,20,30,60]]);
all('nan','nan1',[[NaN,0,50,10,100,20]]);
all('nan','nan2',[[0,0,NaN,NaN,0,0,30,60]]);

const buf=new ArrayBuffer(4), f=new Float32Array(buf), u=new Int32Array(buf);
function ord(v){f[0]=v;const x=u[0];return x<0?-(x&0x7fffffff):x;}
function data(el){
 if(!el)return null;
 const b=el.concatenatedBuffer;
 return new Float32Array(b.buffer);
}
function cmp(a,b){
 const r={exact:true,length:false,maxAbs:0,maxUlp:0};
 if(!a||!b){
   r.exact=a===b;
   r.length=a!==b;
   return r;
 }
 if(a.length!==b.length){r.exact=false;r.length=true;return r;}
 const ab=Buffer.from(a.buffer,a.byteOffset,a.byteLength), bb=Buffer.from(b.buffer,b.byteOffset,b.byteLength);
 if(ab.equals(bb))return r;
 for(let i=0;i<a.length;i++){
   if(Number.isNaN(a[i])&&Number.isNaN(b[i]))continue;
   if(a[i]===b[i]){
      if(!Object.is(a[i],b[i]))r.exact=false;
      continue;
   }
   r.exact=false;
   const d=Math.abs(a[i]-b[i]);
   r.maxAbs=Math.max(r.maxAbs,Number.isNaN(d)?Infinity:d);
   const ulp=Number.isNaN(a[i])||Number.isNaN(b[i])?Infinity:Math.abs(ord(a[i])-ord(b[i]));
   r.maxUlp=Math.max(r.maxUlp,ulp);
 }
 return r;
}
(async()=>{
 await g.StrokeTessAsyncService.instance.init();
 let wasmTri=0, wasmLines=0;
 const original=g.StrokeTessAsyncService.instance.exports;
 const ex=Object.assign({},original);
 g.StrokeTessAsyncService.instance.exports=ex;
 const ot=ex.stroke_tesselate_triangles, ol=ex.stroke_tesselate_lines;
 ex.stroke_tesselate_triangles=function(...args){wasmTri++;return ot.apply(original,args);};
 ex.stroke_tesselate_lines=function(...args){wasmLines++;return ol.apply(original,args);};
 const strict=process.argv.includes('--strict');
 let failures=0;
 const totals={};
 for(const gr of groups){
  for(const mode of ['tri-flat','tri-curves','lines-normal','lines-hairline']){
   const st={total:0,exact:0,empty:0,emptyMismatch:0,lengthMismatch:0,differ:0,within1:0,maxUlp:0,maxAbs:0};
   const samples=[];
   for(const c of gr.cases){
    let a,b,extra=true;
    try {
     if(mode.startsWith('tri')){
       const curves=mode==='tri-curves';
       a=F.getTriangleElementsTS([c.path],curves);
       b=F.getTriangleElements([c.path],curves);
       // Compare the WASM provider itself as well, so fallback cannot hide differences.
       const w=P.getTriangleElements([c.path],curves);
       if(w)b=w;
     }else{
       const sm=mode==='lines-normal'?LineScaleMode.NORMAL:LineScaleMode.HAIRLINE;
       a=F.fillLineElementsTS([c.path],false,sm,null);
       b=F.fillLineElements([c.path],false,sm,null);
       if(a&&b){
         const ai=new Uint8Array(a.indices.attributesBuffer.buffer), bi=new Uint8Array(b.indices.attributesBuffer.buffer);
         extra=Buffer.from(ai).equals(Buffer.from(bi)) && a.numVertices===b.numVertices;
       }
     }
     st.total++;
     const ad=a?data(a):a, bd=b?data(b):b;
     const r=cmp(ad,bd);
     if(!extra)r.exact=false;
     if(r.exact){st.exact++;if(!a)st.empty++;}
     else{
       if(!a||!b)st.emptyMismatch++;
       else if(r.length)st.lengthMismatch++;
       else st.differ++;
       if(!r.length&&r.maxUlp<=1)st.within1++;
       if(!r.length){st.maxUlp=Math.max(st.maxUlp,r.maxUlp);st.maxAbs=Math.max(st.maxAbs,r.maxAbs);}
       if(samples.length<4)samples.push({name:c.name,contours:JSON.stringify(c.path._positions).slice(0,140),a:a?ad.length:String(a),b:b?bd.length:String(b),maxUlp:r.maxUlp,maxAbs:r.maxAbs});
       failures++;
     }
    }catch(e){failures++;st.errors=(st.errors||0)+1;if(samples.length<4)samples.push({name:c.name,error:String(e)});}
   }
   console.log(gr.name,mode,JSON.stringify(st));
   if(samples.length && (!strict || samples.length))console.log('  ',JSON.stringify(samples));
   const t=totals[mode]||(totals[mode]={total:0,exact:0,empty:0,emptyMismatch:0,lengthMismatch:0,differ:0,within1:0,maxUlp:0,maxAbs:0});
   for(const k of Object.keys(t))t[k]=(k==='maxUlp'||k==='maxAbs')?Math.max(t[k],st[k]):t[k]+st[k];
  }
 }
 for(const k of Object.keys(totals))console.log('TOTAL',k,JSON.stringify(totals[k]));
 console.log('wasm calls',wasmTri,wasmLines);
 const assert=require('assert');
 assert(wasmTri>0 && wasmLines>0,'WASM was not called');

 // Simulate out-of-memory results from WASM.
 const p=groups[0].cases.find(c=>c.name==='basic4 c1 j0').path;
 const expectedTri=F.getTriangleElementsTS([p],false);
 const expectedLine=F.fillLineElementsTS([p],false);
 ex.stroke_tesselate_triangles=()=>-1;
 ex.stroke_tesselate_lines=()=>-1;
 assert.strictEqual(P.getTriangleElements([p],false),undefined);
 assert.strictEqual(P.fillLineElements([p],LineScaleMode.NORMAL,0.01,null),undefined);
 assert(cmp(data(expectedTri),data(F.getTriangleElements([p],false))).exact);
 assert(cmp(data(expectedLine),data(F.fillLineElements([p],false))).exact);
 g.StrokeTessAsyncService.instance.exports=original;

 // A missing WebAssembly implementation must resolve and stay on TS.
 const saved=globalThis.WebAssembly;
 const warn=console.warn;
 const service=g.StrokeTessAsyncService.instance;
 try {
   globalThis.WebAssembly=undefined;
   service.status='pending';
   service.exports=null;
   service._initPromise=null;
   console.warn=()=>{};
   await F.prepareWasm();
   assert.strictEqual(service.status,'error');
   assert.strictEqual(P.isReady(),false);
   assert(cmp(data(expectedTri),data(F.getTriangleElements([p],false))).exact);
 } finally {
   globalThis.WebAssembly=saved;
   console.warn=warn;
   service.status='done';
   service.exports=original;
 }
 console.log('Fallback tests passed.');
 if((strict || process.argv.includes('--check'))&&failures)process.exit(1);
})().catch(e=>{console.error(e);process.exit(1)});
