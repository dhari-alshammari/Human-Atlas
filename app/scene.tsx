import {useEffect,useRef} from 'react';
import * as T from 'three';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {createExplosionLayout} from './explosion-layout';
import {decodeModelResponse} from './model-download';
import {PointerTap} from './pointer-tap';
import {MeshoptDecoder} from 'meshoptimizer/decoder';
import {ORGAN_TINTS,SYSTEMS,type Atlas,type SceneState,type Sex} from './anatomy';
import {areaAt,parseSurface,sideAt,sideFits,surfaceId} from './body-surface';
interface Props {atlas:Atlas;sex:Sex;state:SceneState;onSelect:(id:string)=>void;onProgress:(n:number)=>void;onError:(s:string)=>void;labelOf?:(id:string)=>string}
export default function AnatomyScene({atlas,sex,state,onSelect,onProgress,onError,labelOf}:Props){
 const host=useRef<HTMLDivElement>(null),latest=useRef(state),select=useRef(onSelect),label=useRef(labelOf);
 latest.current=state;select.current=onSelect;label.current=labelOf;
 useEffect(()=>{
  const el=host.current!;let disposed=false,frame=0,dirty=true,ready=false,lastView='',lastReset=-1,lastIsolate='',layoutKey='',amount=0;
  let lastState:SceneState|null=null;
  const abort=new AbortController();
  let renderer:T.WebGLRenderer;
  try{renderer=new T.WebGLRenderer({antialias:true,alpha:false,powerPreference:'high-performance'});}catch{onError('This browser could not start the 3D viewer. Please try a browser with WebGL enabled.');return;}
  renderer.setPixelRatio(Math.min(devicePixelRatio,innerWidth<768?1.5:2));renderer.setClearColor('#f2f3f3');renderer.outputColorSpace=T.SRGBColorSpace;renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.12;el.appendChild(renderer.domElement);
  renderer.domElement.setAttribute('aria-label','Interactive human anatomy. Drag to orbit, pinch or scroll to zoom, and tap a structure to inspect it.');
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(34,1,.005,100),controls=new OrbitControls(camera,renderer.domElement);
  camera.position.set(1.4,1.05,3.6);controls.target.set(0,.85,0);controls.enableDamping=true;controls.dampingFactor=.085;controls.minDistance=.3;controls.maxDistance=8;controls.enableZoom=false;controls.enabled=false;controls.minPolarAngle=controls.maxPolarAngle=Math.PI/2-.02;controls.screenSpacePanning=true;controls.addEventListener('change',()=>{dirty=true;});
  const pmrem=new T.PMREMGenerator(renderer),room=new RoomEnvironment(),env=pmrem.fromScene(room,.04);scene.environment=env.texture;room.dispose();pmrem.dispose();
  scene.add(new T.HemisphereLight(0xffffff,0xa7acb2,1.05));
  const key=new T.DirectionalLight(0xfffaf4,2.3);key.position.set(-2,4,3);scene.add(key);
  const rim=new T.DirectionalLight(0xe9f0ff,1.8);rim.position.set(2,2,-3);scene.add(rim);
  const ground=new T.Mesh(new T.CircleGeometry(30,96),new T.MeshStandardMaterial({color:0xd5d9dc,roughness:1}));ground.rotation.x=-Math.PI/2;ground.position.y=-.019;scene.add(ground);
  const platform=new T.Mesh(new T.CylinderGeometry(.68,.7,.028,100),new T.MeshStandardMaterial({color:0xeeeeec,metalness:.12,roughness:.67}));platform.position.y=-.016;scene.add(platform);
  const ring=new T.Mesh(new T.RingGeometry(.63,.632,128),new T.MeshBasicMaterial({color:0x8c969f,transparent:true,opacity:.4,side:T.DoubleSide}));ring.rotation.x=-Math.PI/2;ring.position.y=.001;scene.add(ring);
  const innerRing=new T.Mesh(new T.RingGeometry(.55,.551,128),new T.MeshBasicMaterial({color:0xa4aeb8,transparent:true,opacity:.16,side:T.DoubleSide}));innerRing.rotation.x=-Math.PI/2;innerRing.position.y=.001;scene.add(innerRing);
  const width=T.MathUtils.ceilPowerOfTwo(atlas.parts.length),data=new Float32Array(width*4),partTexture=new T.DataTexture(data,width,1,T.RGBAFormat,T.FloatType);partTexture.needsUpdate=true;
  const selectedData=new Uint8Array(width*4),selectionTexture=new T.DataTexture(selectedData,width,1);selectionTexture.needsUpdate=true;
  // Natural organ colours (2026-12-12): the third channel of the selection texture holds each part's organ colour.
  const TINT_SLOTS=Math.max(1,ORGAN_TINTS.length),tintPalette=Array.from({length:TINT_SLOTS},(_,k)=>new T.Color(ORGAN_TINTS[k]?.color??'#000000'));
  const materials:T.Material[]=[],geometries:T.BufferGeometry[]=[],pickers:(T.Mesh|undefined)[]=[],centers=atlas.parts.map(p=>new T.Vector3().fromArray(p.bounds[0]).add(new T.Vector3().fromArray(p.bounds[1])).multiplyScalar(.5));
  const offsets:T.Vector3[]=[],bounds=atlas.parts.map(p=>new T.Box3(new T.Vector3().fromArray(p.bounds[0]),new T.Vector3().fromArray(p.bounds[1])));
  let packingWidth=1,packingHeight=1;
  const markerPositions=new Float32Array(atlas.parts.length*3),markerGeometry=new T.BufferGeometry();markerGeometry.setAttribute('position',new T.BufferAttribute(markerPositions,3));
  const markerMaterial=new T.PointsMaterial({color:0x64748b,size:5,sizeAttenuation:false,transparent:true,opacity:.72,depthTest:false});
  markerMaterial.onBeforeCompile=shader=>{shader.fragmentShader=shader.fragmentShader.replace('#include <clipping_planes_fragment>','#include <clipping_planes_fragment>\nif (distance(gl_PointCoord, vec2(0.5)) > 0.5) discard;');};
  const markers=new T.Points(markerGeometry,markerMaterial);markers.frustumCulled=false;markers.renderOrder=10;markers.visible=false;scene.add(markers);
  const hover=document.createElement('div');hover.className='part-hover';hover.setAttribute('role','tooltip');hover.hidden=true;el.appendChild(hover);
  type Target={index:number;x:number;y:number;left:number;right:number;top:number;bottom:number};let targets:Target[]=[];
  const projected=new T.Vector3();
  const findTarget=(x:number,y:number,radius:number)=>{
   let best=-1,score=Infinity;
   for(const t of targets){const dx=Math.max(t.left-x,0,x-t.right),dy=Math.max(t.top-y,0,y-t.bottom),distance=Math.hypot(dx,dy);if(distance>radius)continue;const candidate=distance+Math.hypot(t.x-x,t.y-y)*.025;if(candidate<score){score=candidate;best=t.index;}}
   return best;
  };
  const materialFor=(system:string)=>{
   const m=new T.MeshStandardMaterial({color:SYSTEMS.find(s=>s.id===system)?.color??'#aebbb8',metalness:.08,roughness:.53,side:T.DoubleSide,transparent:system==='integumentary',opacity:system==='integumentary'?.1:1,depthWrite:system!=='integumentary'});
   m.onBeforeCompile=shader=>{
    shader.uniforms.partState={value:partTexture};shader.uniforms.selectionState={value:selectionTexture};shader.uniforms.stateWidth={value:width};shader.uniforms.tintPalette={value:tintPalette};
    shader.vertexShader='attribute float partIndex; attribute float surfaceMark; varying float vSurface; uniform sampler2D partState; uniform sampler2D selectionState; uniform float stateWidth; uniform vec3 tintPalette['+TINT_SLOTS+']; varying float partVisible; varying float partSelected; varying float partHighlighted; varying float vTinted; varying vec3 vTint;\n'+shader.vertexShader;
    shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nvec2 stateUv = vec2((partIndex + 0.5) / stateWidth, 0.5); vec4 state = texture2D(partState, stateUv); transformed += state.xyz; partVisible = state.w; vec4 marks = texture2D(selectionState, stateUv); partSelected = marks.r; partHighlighted = marks.g; vSurface = surfaceMark; int tintIndex = int(marks.b * 255.0 + 0.5); vTinted = 0.0; vTint = vec3(0.0); for (int k = 0; k < '+TINT_SLOTS+'; k++) { if (k + 1 == tintIndex) { vTint = tintPalette[k]; vTinted = 1.0; } }');
    shader.fragmentShader='varying float partVisible; varying float partSelected; varying float partHighlighted; varying float vSurface; varying float vTinted; varying vec3 vTint;\n'+shader.fragmentShader;
    shader.fragmentShader=shader.fragmentShader.replace('#include <clipping_planes_fragment>','#include <clipping_planes_fragment>\nif (partVisible < 0.5) discard;');
    shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>','#include <color_fragment>\nif (vTinted > 0.5) diffuseColor.rgb = vTint; diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.01, 0.42, 0.04), partSelected); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.56, 0.29, 0.96), partHighlighted * 0.85); if (vSurface > 1.5) { diffuseColor.rgb = vec3(0.56, 0.29, 0.96); diffuseColor.a = max(diffuseColor.a, 0.62); } else if (vSurface > 0.5) { diffuseColor.rgb = vec3(0.01, 0.42, 0.04); diffuseColor.a = max(diffuseColor.a, 0.7); }');
    // The patient's selection glows a little (2026-12-15): bright green, never confused with the blue of the veins.
    shader.fragmentShader=shader.fragmentShader.replace('#include <emissivemap_fragment>','#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(0.0, 0.2, 0.02) * max(partSelected, step(0.5, vSurface) * (1.0 - step(1.5, vSurface)));');
   };materials.push(m);return m;
  };
  const mats=new Map(SYSTEMS.map(s=>[s.id,materialFor(s.id)]));
  // The skin of the female model is one part (2026-11-22): a tap on it is placed by its position, and an area of it is
  // coloured vertex by vertex. The male model's skin is never shown.
  const skinIndex=atlas.parts.findIndex(p=>p.system==='integumentary'&&p.name==='Skin');
  const skinVertices:{geometry:T.BufferGeometry;v:number;area:string;side:'right'|'left'|null;x:number;y:number;z:number}[]=[];const skinMarks:T.BufferAttribute[]=[];let lastSurfaceKey='';
  const paintSkin=(s:SceneState)=>{
   const chosen=s.selected.map(parseSurface).filter((x):x is NonNullable<typeof x>=>Boolean(x)),wanted=s.highlightedAreas??[];
   const key=JSON.stringify([chosen,wanted,skinVertices.length]);if(key===lastSurfaceKey)return;lastSurfaceKey=key;
   for(const vertex of skinVertices){const mark=wanted.some(w=>w.area===vertex.area&&sideFits(w.side,vertex.side))?2:chosen.some(c=>c.area===vertex.area&&c.side===vertex.side)?1:0;(vertex.geometry.attributes.surfaceMark as T.BufferAttribute).setX(vertex.v,mark);}
   skinMarks.forEach(m=>{m.needsUpdate=true;});dirty=true;
  };
  // Chunks load when a visible system needs them (2026-11-17): the muscles view first; the internal organs' extra
  // chunks only when that view is chosen. Parts, names and picking are unchanged.
  const indexById=new Map(atlas.parts.map((p,i)=>[p.id,i]));
  const loadedChunks=new Set<number>(),requested=new Set<number>();let neededChunks:number[]=[];
  const chunkSystems=atlas.chunks.map((_,ci)=>new Set(atlas.parts.filter(p=>p.chunk===ci).map(p=>p.system as string)));
  const reportProgress=()=>{const done=neededChunks.filter(ci=>loadedChunks.has(ci)).length;onProgress(neededChunks.length?Math.round(done/neededChunks.length*100):100);ready=done===neededChunks.length&&loadedChunks.size>0;dirty=true;};
  const loadChunk=async(ci:number)=>{
   if(atlas.format==='meshopt-1')await MeshoptDecoder.ready;
   const chunk=atlas.chunks[ci],compressed=!!chunk.gzip&&typeof DecompressionStream!=='undefined';const response=await fetch(compressed?chunk.gzip!:chunk.url,{signal:abort.signal});const buffer=await decodeModelResponse(response,chunk.bytes,compressed);if(disposed)return;
   const groups=new Map<string,T.BufferGeometry[]>();
   atlas.parts.forEach((p,i)=>{
    if(p.chunk!==ci)return;
    const g=new T.BufferGeometry();
    if(p.packed){
     // The packed male model (2026-11-22, scripts/pack-models.mjs): meshoptimizer's codec, positions as 16-bit steps
     // inside the part's box, normals as 8-bit directions.
     const {vertices:n,v,n:nm,i:ix}=p.packed,bytes=new Uint8Array(buffer),[min,max]=p.bounds;
     const q=new Uint16Array(n*4);MeshoptDecoder.decodeGltfBuffer(new Uint8Array(q.buffer),n,8,bytes.subarray(v[0],v[0]+v[1]),'ATTRIBUTES');
     const r=new Int8Array(n*4);MeshoptDecoder.decodeGltfBuffer(new Uint8Array(r.buffer),n,4,bytes.subarray(nm[0],nm[0]+nm[1]),'ATTRIBUTES');
     const idx=new Uint32Array(p.indexCount);MeshoptDecoder.decodeGltfBuffer(new Uint8Array(idx.buffer),p.indexCount,4,bytes.subarray(ix[0],ix[0]+ix[1]),'TRIANGLES');
     const pos=new Float32Array(n*3),nor=new Int8Array(n*3);
     for(let k=0;k<n;k++)for(let c=0;c<3;c++){pos[k*3+c]=min[c]+q[k*4+c]/65535*(max[c]-min[c]);nor[k*3+c]=r[k*4+c];}
     g.setAttribute('position',new T.BufferAttribute(pos,3));g.setAttribute('normal',new T.BufferAttribute(nor,3,true));g.setIndex(new T.BufferAttribute(idx,1));
    }else{
     g.setAttribute('position',new T.BufferAttribute(new Float32Array(buffer,p.positions,p.vertexCount*3),3));
     // GPU normalized signed-short normals keep the complete atlas compact in memory.
     g.setAttribute('normal',new T.BufferAttribute(new Int16Array(buffer,p.normals,p.vertexCount*3),3,true));g.setIndex(new T.BufferAttribute(new Uint32Array(buffer,p.indices,p.indexCount),1));
    }
    g.boundingBox=bounds[i].clone();g.computeBoundingSphere();const pick=new T.Mesh(g);pick.matrixAutoUpdate=false;pickers[i]=pick;geometries.push(g);
    g.setAttribute('partIndex',new T.BufferAttribute(new Float32Array(p.vertexCount).fill(i),1));
    const list=groups.get(p.system)??[];list.push(g);groups.set(p.system,list);
   });
   groups.forEach((gs,system)=>{const geometry=mergeGeometries(gs,false);if(!geometry)throw new Error('Could not assemble anatomy geometry.');geometries.push(geometry);
    // Every vertex carries a skin mark (0 none, 1 the patient's selected area, 2 the doctor's highlight); only the skin uses it.
    const marks=new T.BufferAttribute(new Float32Array(geometry.attributes.position.count),1);geometry.setAttribute('surfaceMark',marks);
    if(system==='integumentary'&&skinIndex>=0){const index=geometry.attributes.partIndex as T.BufferAttribute,pos=geometry.attributes.position as T.BufferAttribute,point=[0,0,0];
     for(let v=0;v<pos.count;v++){if(index.getX(v)!==skinIndex)continue;point[0]=pos.getX(v);point[1]=pos.getY(v);point[2]=pos.getZ(v);skinVertices.push({geometry,v,area:areaAt(sex,point),side:sideAt(point),x:point[0],y:point[1],z:point[2]});}
     skinMarks.push(marks);lastSurfaceKey='';}
    const mesh=new T.Mesh(geometry,mats.get(system as never));mesh.frustumCulled=false;scene.add(mesh);});
   lastState=null;loadedChunks.add(ci);reportProgress();
  };
  const ensureChunks=(systems:string[],extra:string[]=[])=>{
   const wanted=new Set(systems),extraChunks=new Set(extra.map(id=>atlas.parts[indexById.get(id)??-1]?.chunk).filter(ci=>ci!==undefined));
   neededChunks=atlas.chunks.map((_,ci)=>ci).filter(ci=>extraChunks.has(ci)||[...chunkSystems[ci]].some(id=>wanted.has(id)));
   const queue=neededChunks.filter(ci=>!requested.has(ci));queue.forEach(ci=>requested.add(ci));reportProgress();if(!queue.length)return;
   (async()=>{try{let cursor=0;await Promise.all(Array.from({length:3},async()=>{while(cursor<queue.length){const i=queue[cursor++];await loadChunk(i);}}));}catch(e){if(!disposed)onError(e instanceof Error?e.message:'Could not load the anatomy.');}})();
  };
  let lastWanted='',preloading=false;
  // The whole body, centred, below the small top bar (2026-11-17): the earlier layout reserved room for panels.
  // The frame is the parts of the chosen view (the organs view is smaller than the whole body).
  const bodyBox=new T.Box3(),bodyCenter=new T.Vector3(),bodySize=new T.Vector3();let fitDistance=4;
  const frameVisible=()=>{const shown=new Set<string>(latest.current.visible);bodyBox.makeEmpty();atlas.parts.forEach((p,i)=>{if(shown.has(p.system))bodyBox.union(bounds[i]);});if(bodyBox.isEmpty())bounds.forEach(b=>bodyBox.union(b));bodyBox.getCenter(bodyCenter);bodyBox.getSize(bodySize);};
  const fit=(view:string,extent=0)=>{
   if(extent<=.1){frameVisible();const top=Math.max(64,(document.querySelector('.atlas-bar')?.getBoundingClientRect().bottom??56)+8),bottom=16,h=Math.max(160,el.clientHeight-top-bottom),half=Math.tan(T.MathUtils.degToRad(camera.fov/2));
    const distance=Math.max(bodySize.y*1.06*el.clientHeight/h,bodySize.x*1.1/camera.aspect)/(2*half);
    const direction=view==='back'?new T.Vector3(0,.02,-1):new T.Vector3(0,.02,1);
    camera.clearViewOffset();camera.setViewOffset(el.clientWidth,el.clientHeight,0,-(top-bottom)/2,el.clientWidth,el.clientHeight);
    controls.target.copy(bodyCenter);camera.position.copy(bodyCenter).addScaledVector(direction,distance);controls.maxDistance=distance*1.35;fitDistance=distance;controls.update();dirty=true;return;}
   const aspect=camera.aspect,mobile=el.clientWidth<768,normalDistance=mobile?Math.max(4.5,1.8*el.clientHeight/Math.max(160,el.clientHeight-350)/(2*Math.tan(T.MathUtils.degToRad(camera.fov/2)))):4;
   const reservedHeight=mobile?350:270;const availableAspect=Math.max(.35,(el.clientWidth-(mobile?40:340))/Math.max(160,el.clientHeight-reservedHeight));const atlasDistance=Math.max(packingHeight,packingWidth/availableAspect)/(2*Math.tan(T.MathUtils.degToRad(camera.fov/2)))*(el.clientHeight/Math.max(160,el.clientHeight-reservedHeight))*1.08;
   const distance=T.MathUtils.lerp(normalDistance,Math.max(.2,atlasDistance),extent);if(extent>.8)view='front';
   const direction=view==='front'?new T.Vector3(0,.02,1):view==='back'?new T.Vector3(0,.02,-1):view==='side'?new T.Vector3(1,.02,0):new T.Vector3(.35,.06,1).normalize();
   controls.target.set(extent>.1&&el.clientWidth>767?-packingWidth*.12:0,extent>.1||mobile?.85:.68,0);camera.position.copy(controls.target).addScaledVector(direction,distance);controls.update();dirty=true;
  };
  const resize=()=>{layoutKey='';lastState=null;renderer.setPixelRatio(Math.min(devicePixelRatio,el.clientWidth<768||el.clientHeight<600?1.5:2));camera.aspect=el.clientWidth/el.clientHeight;camera.updateProjectionMatrix();renderer.setSize(el.clientWidth,el.clientHeight);fit(latest.current.view,amount);};const observer=new ResizeObserver(resize);observer.observe(el);
  const raycaster=new T.Raycaster(),pointer=new T.Vector2(),tap=new PointerTap(),worldBox=new T.Box3(),hitPoint=new T.Vector3();
  const down=(e:PointerEvent)=>{hover.hidden=true;tap.down(e.pointerId,e.clientX,e.clientY,e.pointerType==='touch'?12:5);};
  const move=(e:PointerEvent)=>{tap.move(e.pointerId,e.clientX,e.clientY);if(e.buttons||amount<.5||e.pointerType==='touch'){hover.hidden=true;return;}const rect=el.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top,index=findTarget(x,y,12);hover.hidden=index<0;renderer.domElement.style.cursor=index<0?'grab':'pointer';if(index>=0){hover.textContent=label.current?.(atlas.parts[index].id)||atlas.parts[index].name;hover.style.left=`${Math.max(8,Math.min(x+14,el.clientWidth-260))}px`;hover.style.top=`${Math.max(8,Math.min(y+18,el.clientHeight-55))}px`;}};
  const cancel=(e:PointerEvent)=>tap.cancel(e.pointerId);
  const up=(e:PointerEvent)=>{
   const validTap=tap.up(e.pointerId,e.clientX,e.clientY);if(!validTap||!ready)return;const rect=renderer.domElement.getBoundingClientRect();pointer.set((e.clientX-rect.left)/rect.width*2-1,-(e.clientY-rect.top)/rect.height*2+1);raycaster.setFromCamera(pointer,camera);
   let nearest=Infinity,found=-1;const hasSolid=atlas.parts.some((p,i)=>p.system!=='integumentary'&&data[i*4+3]>.5);
   // A tap chooses what suits the view (2026-11-22): outside the vessels view an artery or vein counts as 2 cm further
   // away, so in «كل شي» the muscle under a small vein is chosen; in the vessels view nothing is held back.
   const visibleNow=latest.current.visible,vesselView=!visibleNow.includes('muscular')&&!visibleNow.includes('digestive')&&!visibleNow.includes('skeletal');
   const extraDistance=(i:number)=>!vesselView&&(atlas.parts[i].system==='arterial'||atlas.parts[i].system==='venous')?.02:0;
   pickers.forEach((mesh,i)=>{if(!mesh||data[i*4+3]<.5||(hasSolid&&atlas.parts[i].system==='integumentary'))return;worldBox.copy(bounds[i]).translate(mesh.position);if(!raycaster.ray.intersectBox(worldBox,hitPoint))return;const hits=raycaster.intersectObject(mesh,false);if(hits[0]&&hits[0].distance+extraDistance(i)<nearest){nearest=hits[0].distance+extraDistance(i);found=i;}});
   // The visible skin (female model): a tap that lands on skin with no bone or muscle just under it (within 2.5 cm)
   // selects the area of the skin where it landed, so a tap on the belly is the belly, not the spine behind it.
   const skin=skinIndex>=0?pickers[skinIndex]:undefined;
   if(skin&&sex==='female'&&data[skinIndex*4+3]>.5&&amount<.1){const hits=raycaster.intersectObject(skin,false);if(hits[0]&&(found<0||nearest-hits[0].distance>.025)){const p=hits[0].point;hover.hidden=true;select.current(surfaceId(areaAt(sex,[p.x,p.y,p.z]),sideAt([p.x,p.y,p.z])));return;}}
   if(found<0&&amount>.45)found=findTarget(e.clientX-rect.left,e.clientY-rect.top,e.pointerType==='touch'?24:16);if(found>=0){hover.hidden=true;select.current(atlas.parts[found].id);}
  };
  // Zoom on the exact spot under the fingers or the mouse (2026-11-17): the camera and the orbit centre move towards
  // that point together, so it stays under the fingers; the orbit centre never leaves the body.
  const zoomPlane=new T.Plane(),zoomRay=new T.Raycaster(),zoomNdc=new T.Vector2(),focus=new T.Vector3(),viewDir=new T.Vector3();
  const zoomAt=(clientX:number,clientY:number,scale:number)=>{
   const rect=renderer.domElement.getBoundingClientRect();zoomNdc.set((clientX-rect.left)/rect.width*2-1,-(clientY-rect.top)/rect.height*2+1);
   const current=camera.position.distanceTo(controls.target),next=T.MathUtils.clamp(current*scale,controls.minDistance,controls.maxDistance);if(Math.abs(next-current)<1e-6)return;const k=next/current;
   camera.getWorldDirection(viewDir);zoomPlane.setFromNormalAndCoplanarPoint(viewDir,controls.target);zoomRay.setFromCamera(zoomNdc,camera);
   if(!zoomRay.ray.intersectPlane(zoomPlane,focus))focus.copy(controls.target);
   camera.position.sub(focus).multiplyScalar(k).add(focus);controls.target.sub(focus).multiplyScalar(k).add(focus);keepOnScreen();controls.update();dirty=true;
  };
  // The body always stays on the screen (2026-11-18): the orbit centre may move only as far as the body still
  // reaches the screen edges, so no empty space or floor fills the screen, whatever the zoom.
  const keepOnScreen=()=>{
   const halfH=camera.position.distanceTo(controls.target)*Math.tan(T.MathUtils.degToRad(camera.fov/2)),halfW=halfH*camera.aspect;
   // When zoomed in, the view may go a little past the ends of the body (2026-11-18: the toes, the top of the head and
   // the fingertips are nearer the camera than the middle of the body, so they were cut off at the edge).
   const zoomedIn=T.MathUtils.clamp((fitDistance-camera.position.distanceTo(controls.target))/(fitDistance*.5),0,1);
   const limit=(min:number,max:number,half:number,value:number)=>{const centre=(min+max)/2,room=Math.max(0,(max-min)/2-half)+.75*half*zoomedIn;return T.MathUtils.clamp(value,centre-room,centre+room);};
   const t=controls.target,next=new T.Vector3(limit(bodyBox.min.x,bodyBox.max.x,halfW,t.x),limit(bodyBox.min.y,bodyBox.max.y,halfH,t.y),limit(bodyBox.min.z,bodyBox.max.z,halfW,t.z));
   const shift=next.sub(t);if(shift.lengthSq()>1e-12){t.add(shift);camera.position.add(shift);}
  };
  controls.addEventListener('change',keepOnScreen);
  // Our own gestures (2026-11-18), instead of the library's: one finger left/right turns the body on its own
  // axis, one finger up/down slides the view along the body (head to feet); two fingers zoom on the spot between
  // them and slide with them. The body never tilts, and keepOnScreen stops the view at the head and the feet.
  const pointers=new Map<number,{x:number;y:number}>();let lastPinch=0,lastMid:{x:number;y:number}|null=null;
  const worldPerPixel=()=>2*camera.position.distanceTo(controls.target)*Math.tan(T.MathUtils.degToRad(camera.fov/2))/Math.max(1,el.clientHeight);
  const rightAxis=new T.Vector3(),worldUp=new T.Vector3(0,1,0);
  const slide=(dx:number,dy:number)=>{const k=worldPerPixel();rightAxis.setFromMatrixColumn(camera.matrixWorld,0).setY(0).normalize();const shift=rightAxis.multiplyScalar(-dx*k).addScaledVector(worldUp,dy*k);controls.target.add(shift);camera.position.add(shift);};
  // One finger turns the body around the point in the middle of the view (the orbit centre), which follows the zoom.
  const turn=(dx:number)=>{const offset=camera.position.clone().sub(controls.target).applyAxisAngle(worldUp,-dx*2*Math.PI/Math.max(320,el.clientWidth)*(isZoomed()?.55:.9));camera.position.copy(controls.target).add(offset);};
  const settle=()=>{keepOnScreen();controls.update();dirty=true;};
  // Zoomed in: «لف» turns around the place in view instead of fitting the whole body again.
  const isZoomed=()=>camera.position.distanceTo(controls.target)<fitDistance*.85;
  const middle=()=>{const [a,b]=[...pointers.values()];return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.hypot(a.x-b.x,a.y-b.y)};};
  // A quick swipe keeps gliding a little and slows down, like scrolling a page (2026-11-18).
  const glide={vx:0,vy:0,last:0,pan:false};
  const gestureDown=(e:PointerEvent)=>{glide.vx=glide.vy=0;glide.last=performance.now();pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});try{renderer.domElement.setPointerCapture(e.pointerId);}catch{/* a synthetic pointer */}if(pointers.size===2){const m=middle();lastPinch=m.d;lastMid={x:m.x,y:m.y};}};
  const gestureMove=(e:PointerEvent)=>{
   const previous=pointers.get(e.pointerId);if(!previous)return;if(e.pointerType==='mouse'&&!e.buttons){pointers.delete(e.pointerId);return;}
   const dx=e.clientX-previous.x,dy=e.clientY-previous.y;pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
   // Changed 2026-11-22 (owner request): one finger always turns the body around the point in the middle of the view,
   // also when zoomed in (zoom on the shoulder and turn around it); two fingers move up, down and sideways and zoom.
   // With a mouse: drag turns; right-drag or shift-drag moves; the wheel zooms.
   if(pointers.size===1){const now=performance.now(),ms=Math.max(1,now-glide.last);glide.last=now;
    glide.pan=e.pointerType==='mouse'&&(e.shiftKey||e.buttons===2);glide.vx=T.MathUtils.lerp(glide.vx,dx/ms,.5);glide.vy=T.MathUtils.lerp(glide.vy,glide.pan?dy/ms:0,.5);
    if(glide.pan)slide(dx,dy);else turn(dx);settle();return;}
   if(pointers.size===2&&lastMid){const m=middle();
    if(lastPinch>1&&m.d>1)zoomAt(m.x,m.y,lastPinch/m.d);slide(m.x-lastMid.x,m.y-lastMid.y);lastPinch=m.d;lastMid={x:m.x,y:m.y};settle();}
  };
  const gestureUp=(e:PointerEvent)=>{if(pointers.size>1||performance.now()-glide.last>80)glide.vx=glide.vy=0;pointers.delete(e.pointerId);lastMid=null;lastPinch=0;if(pointers.size===2){const m=middle();lastPinch=m.d;lastMid={x:m.x,y:m.y};}};
  const wheel=(e:WheelEvent)=>{e.preventDefault();zoomAt(e.clientX,e.clientY,Math.exp(e.deltaY*.0015));};
  renderer.domElement.addEventListener('pointerdown',gestureDown);renderer.domElement.addEventListener('pointermove',gestureMove);renderer.domElement.addEventListener('pointerup',gestureUp);renderer.domElement.addEventListener('pointercancel',gestureUp);renderer.domElement.addEventListener('wheel',wheel,{passive:false});const noMenu=(e:Event)=>e.preventDefault();renderer.domElement.addEventListener('contextmenu',noMenu);
  renderer.domElement.addEventListener('pointerdown',down);renderer.domElement.addEventListener('pointermove',move);renderer.domElement.addEventListener('pointerup',up);renderer.domElement.addEventListener('pointercancel',cancel);
  // The doctor's highlight is brought into view (2026-11-20): the camera moves to the coloured place, from the front or
  // the back, close enough that a toe or a small muscle is easy to see; the patient can then zoom and move as usual.
  // Changed 2026-11-22: a coloured area of the skin (female model) counts too.
  let lastHighlight='';
  const frameHighlight=(ids:string[],areas:{area:string;side:string}[],view:string)=>{
   const box=new T.Box3();ids.forEach(id=>{const i=indexById.get(id);if(i!==undefined)box.union(bounds[i]);});
   const corner=new T.Vector3();for(const vertex of skinVertices)if(areas.some(w=>w.area===vertex.area&&sideFits(w.side,vertex.side)))box.expandByPoint(corner.set(vertex.x,vertex.y,vertex.z));
   if(box.isEmpty())return;
   const center=box.getCenter(new T.Vector3()),size=box.getSize(new T.Vector3()),half=Math.tan(T.MathUtils.degToRad(camera.fov/2));
   const distance=T.MathUtils.clamp(Math.max(size.y/.4,size.x/.4/camera.aspect)/(2*half),fitDistance*.2,fitDistance);
   const direction=view==='back'?new T.Vector3(0,.02,-1):new T.Vector3(0,.02,1);
   controls.target.copy(center);camera.position.copy(center).addScaledVector(direction.normalize(),distance);keepOnScreen();controls.update();dirty=true;
  };
  const clock=new T.Clock();let lastExtent=-1;
  const animate=()=>{
   if(disposed)return;frame=requestAnimationFrame(animate);const dt=Math.min(clock.getDelta(),.05),s=latest.current;
   if(!pointers.size&&(Math.abs(glide.vx)>.02||Math.abs(glide.vy)>.02)){const ms=dt*1000;if(glide.pan)slide(glide.vx*ms,glide.vy*ms);else turn(glide.vx*ms);settle();const decay=Math.exp(-dt*4);glide.vx*=decay;glide.vy*=decay;}
   const wantedKey=s.visible.join(',')+':'+(s.extra??[]).length;if(wantedKey!==lastWanted){lastWanted=wantedKey;ensureChunks(s.visible,s.extra??[]);}
   // Once the first view is on screen, the other views' files load quietly behind it (2026-11-22), two at a time, so
   // any button then opens at once. They are kept by the browser (vercel.json), so a second visit is quick too.
   if(ready&&!preloading){preloading=true;setTimeout(()=>{const rest=atlas.chunks.map((_,ci)=>ci).filter(ci=>!requested.has(ci));rest.forEach(ci=>requested.add(ci));let cursor=0;
    Promise.all(Array.from({length:2},async()=>{while(cursor<rest.length&&!disposed){const ci=rest[cursor++];try{await loadChunk(ci);}catch{requested.delete(ci);}}})).catch(()=>{});},800);}
   const changed=lastState?.visible!==s.visible||lastState?.extra!==s.extra||lastState?.hidden!==s.hidden||lastState?.tints!==s.tints||lastState?.selected!==s.selected||lastState?.highlighted!==s.highlighted||lastState?.isolate!==s.isolate;
   const moving=Math.abs(amount-s.explode)>.0001;
   if(moving){amount=T.MathUtils.damp(amount,s.explode,8,dt);dirty=true;}
   if(changed||moving||lastExtent<0){
    const visible=new Set(s.visible),selection=new Set(s.selected),marked=new Set(s.highlighted??[]),extra=new Set(s.extra??[]),hidden=new Set(s.hidden??[]);
    const visibleParts=atlas.parts.filter(p=>s.isolate?selection.has(p.id):((visible.has(p.system)||extra.has(p.id))&&!hidden.has(p.id))||selection.has(p.id)||marked.has(p.id));
    const nextLayoutKey=visibleParts.map(p=>p.id).join(',')+':'+camera.aspect.toFixed(3);
    if(nextLayoutKey!==layoutKey){const layout=createExplosionLayout(visibleParts,camera.aspect);packingWidth=layout.width;packingHeight=layout.height;atlas.parts.forEach((p,i)=>{const cell=layout.cells.get(p.id);offsets[i]=cell?new T.Vector3(cell.x,cell.y+.85,0):centers[i].clone();});layoutKey=nextLayoutKey;if(amount>.05&&!s.isolate)fit(s.view,Math.max(0,(amount-.3)/.7));}

    atlas.parts.forEach((p,i)=>{
     const c=centers[i],destination=offsets[i];let dx=0,dy=0,dz=0;
     if(amount<=.45){const t=amount/.45;const group=SYSTEMS.findIndex(sys=>sys.id===p.system);const angle=group/SYSTEMS.length*Math.PI*2;dx=Math.sin(angle)*t*.48;dy=(c.y-.85)*t*.28;dz=Math.cos(angle)*t*.48;}
     else {const t=(amount-.45)/.55,group=SYSTEMS.findIndex(sys=>sys.id===p.system),angle=group/SYSTEMS.length*Math.PI*2;dx=T.MathUtils.lerp(Math.sin(angle)*.48,destination.x-c.x,t);dy=T.MathUtils.lerp((c.y-.85)*.28,destination.y-c.y,t);dz=T.MathUtils.lerp(Math.cos(angle)*.48,-c.z,t);}
     const selected=selection.has(p.id),highlighted=marked.has(p.id);data.set([dx,dy,dz,(s.isolate?selected:((visible.has(p.system)||extra.has(p.id))&&!hidden.has(p.id))||selected||highlighted)?1:0],i*4);selectedData[i*4]=selected?255:0;selectedData[i*4+1]=highlighted?255:0;selectedData[i*4+2]=s.tints?.[p.id]??0;
     markerPositions.set(data[i*4+3]>.5?[c.x+dx,c.y+dy,c.z+dz]:[10000,10000,10000],i*3);const mesh=pickers[i];if(mesh){mesh.position.set(dx,dy,dz);mesh.updateMatrix();mesh.updateMatrixWorld(true);}
    });partTexture.needsUpdate=true;selectionTexture.needsUpdate=true;markerGeometry.attributes.position.needsUpdate=true;lastState=s;lastExtent=amount;dirty=true;
   }
   if(s.reset!==lastReset||(s.view!==lastView&&!isZoomed())){fit(s.view,amount);lastView=s.view;lastReset=s.reset;}
   else if(s.view!==lastView){/* «لف» while zoomed in: the same place, seen from the other side */const offset=camera.position.clone().sub(controls.target).applyAxisAngle(new T.Vector3(0,1,0),Math.PI);camera.position.copy(controls.target).add(offset);settle();lastView=s.view;}
   paintSkin(s);
   const highlightKey=(s.highlighted??[]).join(',')+JSON.stringify(s.highlightedAreas??[])+':'+skinVertices.length;if(highlightKey!==lastHighlight){lastHighlight=highlightKey;if((s.highlighted??[]).length||(s.highlightedAreas??[]).length)frameHighlight(s.highlighted??[],s.highlightedAreas??[],s.view);}
   if(moving&&!s.isolate)fit(amount>.5?'front':s.view,Math.max(0,(amount-.3)/.7));
   const isolateKey=s.isolate?s.selected.join(',')+':'+s.reset+':'+s.inspectorOpen+':'+camera.aspect:'';
   if(isolateKey!==lastIsolate||(s.isolate&&moving)){
    if(s.isolate){const box=new T.Box3();atlas.parts.forEach((p,i)=>{if(s.selected.includes(p.id))box.union(bounds[i].clone().translate(new T.Vector3(data[i*4],data[i*4+1],data[i*4+2])));});
     if(!box.isEmpty()){const center=box.getCenter(new T.Vector3()),size=box.getSize(new T.Vector3());const w=el.clientWidth,h=el.clientHeight,mobile=w<768,landscape=w>h&&h<=600;let left=20,right=w-20,top=mobile?175:110,bottom=h-170;if(s.inspectorOpen){if(landscape){right=w-335;top=100;bottom=h-125;}else if(mobile){const sheet=document.querySelector('.detail-sheet')?.getBoundingClientRect(),header=document.querySelector('.identity')?.getBoundingClientRect();top=(header?.bottom??94)+16;bottom=(sheet?.top??h*.58-139)-16;}else{right=w-370;left=w>1100?285:25;}}const availableWidth=Math.max(150,right-left),availableHeight=Math.max(40,bottom-top);camera.setViewOffset(w,h,w/2-(left+right)/2,h/2-(top+bottom)/2,w,h);const distance=Math.max(.07,Math.max(size.y*h/availableHeight,size.x*w/availableWidth/camera.aspect,size.z)/(2*Math.tan(T.MathUtils.degToRad(camera.fov/2)))*1.35);controls.maxDistance=Math.max(40,distance*2);controls.target.copy(center);camera.position.copy(center).add(new T.Vector3(.2,.1,1).normalize().multiplyScalar(distance));controls.update();dirty=true;}
    }else if(lastIsolate){camera.clearViewOffset();fit(s.view,amount);}
    lastIsolate=isolateKey;
   }
   controls.enableRotate=amount<.8;controls.mouseButtons.LEFT=amount<.8?T.MOUSE.ROTATE:T.MOUSE.PAN;controls.touches.ONE=amount<.8?T.TOUCH.ROTATE:T.TOUCH.PAN;ground.visible=platform.visible=ring.visible=innerRing.visible=false;markers.visible=amount>.75;controls.autoRotate=s.rotate&&!s.isolate&&amount<.4;controls.autoRotateSpeed=.65;controls.update();if(controls.autoRotate)dirty=true;
   if(dirty){renderer.render(scene,camera);targets=[];if(amount>.45){const hasSolid=atlas.parts.some((p,i)=>p.system!=='integumentary'&&data[i*4+3]>.5);atlas.parts.forEach((p,i)=>{if(data[i*4+3]<.5||(hasSolid&&p.system==='integumentary'))return;let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;for(let corner=0;corner<8;corner++){projected.set(p.bounds[(corner&1)?1:0][0]+data[i*4],p.bounds[(corner&2)?1:0][1]+data[i*4+1],p.bounds[(corner&4)?1:0][2]+data[i*4+2]).project(camera);const x=(projected.x+1)*el.clientWidth/2,y=(1-projected.y)*el.clientHeight/2;left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}projected.copy(centers[i]).add(new T.Vector3(data[i*4],data[i*4+1],data[i*4+2])).project(camera);if(projected.z< -1||projected.z>1)return;targets.push({index:i,x:(projected.x+1)*el.clientWidth/2,y:(1-projected.y)*el.clientHeight/2,left,right,top,bottom});});}dirty=false;}

  };animate();
  const contextLost=(e:Event)=>{e.preventDefault();onError('The 3D session was paused by your device. Reload to continue.');};renderer.domElement.addEventListener('webglcontextlost',contextLost);
  return()=>{disposed=true;abort.abort();renderer.domElement.removeEventListener('wheel',wheel);cancelAnimationFrame(frame);observer.disconnect();controls.dispose();geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());scene.traverse(o=>{if(o instanceof T.Mesh&&!geometries.includes(o.geometry)){o.geometry.dispose();const ms=Array.isArray(o.material)?o.material:[o.material];ms.forEach(m=>m.dispose());}});env.dispose();partTexture.dispose();selectionTexture.dispose();markerGeometry.dispose();markerMaterial.dispose();hover.remove();renderer.dispose();renderer.domElement.remove();};
 },[atlas]);
 return <div className="scene" ref={host}/>;
}
