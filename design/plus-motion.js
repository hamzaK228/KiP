import { animate, scroll } from 'motion';
import { createTimeline, stagger } from 'animejs';

const steps=[0,.50,1];
const colors=[
  [32,41,38],
  [59,39,50],
  [224,218,201]
];
const stops=[0,.28,.50,.72,1];
// Photo placement uses stage-relative percentages rather than screen pixels.
// x, y, width, scale, rotation, opacity
const desktop=[
  [[15,25,15,1,-5,1],[5,19,15,.87,-9,.85],[-5,17,14,.65,-14,0],[-5,17,14,.6,-15,0],[-8,9,12,.5,-18,0]],
  [[61,44,37,1,0,1],[64,41,38,1.10,2,.78],[70,38,30,.89,5,0],[76,31,27,.9,7,0],[90,26,20,.85,9,0]],
  [[82,62,20,1,0,1],[86,61,19,1.1,3,.62],[92,56,16,.8,7,0],[98,56,10,.7,8,0],[99,48,10,.55,10,0]],
  [[82,76,33,.73,10,0],[73,59,37,.9,4,.36],[62,45,40,1,0,1],[44,44,40,1.07,-2,.57],[25,30,32,.95,-6,0]],
  [[32,72,20,.65,6,0],[28,68,21,.76,4,.22],[82,57,19,1,5,1],[91,54,19,.84,9,.52],[98,47,13,.74,9,0]],
  [[85,76,39,.77,8,0],[86,74,39,.8,9,0],[91,74,43,.85,7,0],[76,57,45,1.04,3,.43],[64,44,53,1,0,1]]
];
const mobile=[
  [[21,36,25,1,-6,1],[18,25,22,.86,-10,.70],[4,22,18,.7,-14,0],[2,17,18,.67,-15,0],[-6,17,14,.5,-18,0]],
  [[51,36,51,1,0,1],[57,27,53,1.08,2,.75],[75,24,48,.86,7,0],[82,22,44,.83,9,0],[91,19,35,.8,10,0]],
  [[83,42,24,1,2,1],[88,36,23,.92,6,.60],[99,32,15,.73,9,0],[100,27,15,.72,9,0],[104,27,12,.55,10,0]],
  [[84,57,54,.79,8,0],[76,42,55,.91,4,.32],[48,30,60,1,0,1],[37,26,57,1.03,-2,.58],[28,23,47,.91,-6,0]],
  [[43,69,25,.72,7,0],[58,58,28,.85,4,.2],[77,36,28,1,5,1],[90,32,25,.88,8,.55],[98,27,19,.7,11,0]],
  [[85,59,58,.72,8,0],[85,57,58,.78,8,0],[87,52,59,.88,7,0],[75,40,63,1.04,3,.47],[56,30,67,1,0,1]]
];
const clamp=value=>Math.max(0,Math.min(1,value));
const mix=(a,b,t)=>a+(b-a)*t;
const ease=t=>t*t*(3-2*t);

export function mountChapters(main) {
  const motionQuery=matchMedia('(prefers-reduced-motion: reduce)');
  const mast=document.querySelector('.topbar');
  const photos=[...main.querySelectorAll('[data-chapter-photos], .atelier-demo')];
  const headings=[...main.querySelectorAll('[data-chapter-reveal]')];
  let tracking=[],observer;
  const animations=new Set();
  function stop(){
    tracking.forEach(end=>end());
    tracking=[];
    observer?.disconnect();
    animations.forEach(animation=>animation.cancel());
    animations.clear();
    mast.style.removeProperty('--read-progress');
    photos.forEach(node=>{
      node.style.removeProperty('--drift');
      node.style.removeProperty('--opening');
    });
  }
  function watch(){
    stop();
    if(motionQuery.matches)return;
    tracking.push(scroll(value=>mast.style.setProperty('--read-progress',value),{target:main,offset:['start start','end end']}));
    photos.forEach(node=>{
      let last;
      tracking.push(scroll(progress=>{
        const drift=Math.round((progress-.5)*100)/100;
        if(drift===last)return;
        node.style.setProperty('--drift',drift);
        node.style.setProperty('--opening',1-ease(clamp(progress/.52)));
        last=drift;
      },{target:node,offset:['start end','end start']}));
    });
    observer=new IntersectionObserver(entries=>entries.forEach(({isIntersecting,target})=>{
      if(!isIntersecting)return;
      observer.unobserve(target);
      const heading=target.querySelector('h2');
      if(!heading)return;
      const animation=animate(heading,{opacity:[.64,1],y:[24,0]},
        {duration:.58,ease:[.2,.7,.24,1]});
      animations.add(animation);
      void animation.then(()=>animations.delete(animation));
    }),{threshold:.22});
    headings.forEach(heading=>observer.observe(heading));
  }
  motionQuery.addEventListener('change',watch);
  window.addEventListener('pagehide',stop);
  window.addEventListener('pageshow',event=>{if(event.persisted)watch();});
  watch();
}

export function mountEdition(section) {
  if(!section) return;
  const stage=section.querySelector('.edition-stage');
  const looks=section.dataset.skus.split(',');
  const plates=[...section.querySelectorAll('.edition-plate')];
  const titles=[...section.querySelectorAll('[data-editorial]')];
  const buttons=[...section.querySelectorAll('[data-edition-jump]')];
  const motionQuery=matchMedia('(prefers-reduced-motion: reduce)');
  const mobileQuery=matchMedia('(max-width: 736px)');
  const anchor=section.querySelector('#edition-item');
  const fitter=section.querySelector('#edition-try');
  const count=section.querySelector('#edition-count');
  let selected=-1,progress=0,stopTracking,entrance,intro;
  function activate(index) {
    if(index===selected)return;
    const displaced=titles[selected]?.contains(document.activeElement);
    selected=index;
    section.dataset.look=String(index);
    titles.forEach((title,i)=>{title.hidden=i!==index;});
    if(displaced)titles[index].querySelector('h1,h2')?.focus({preventScroll:true});
    buttons.forEach((button,i)=>button.setAttribute('aria-pressed',String(i===index)));
    const sku=looks[index];
    anchor.href=sku?'/product?sku='+encodeURIComponent(sku):'/catalog';
    fitter.href=sku?'/fitting?sku='+encodeURIComponent(sku):'/fitting';
    count.textContent='0'+(index+1)+' / 03';
    entrance?.cancel();
    if(index>0&&!motionQuery.matches) {
      entrance=animate(titles[index].querySelectorAll('h2 span'),{opacity:[0,1],y:[26,0]},
        {duration:.4,delay:(i)=>i*.065,ease:[.2,.7,.24,1]});
    }
  }
  function layoutAt(value) {
    progress=clamp(value);
    const index=progress<.30?0:progress<.74?1:2;
    activate(index);
    const tone=progress<.6?0:1;
    const amount=ease(clamp(tone===0?(progress-.18)/.28:(progress-.64)/.28));
    const rgb=colors[tone].map((channel,k)=>Math.round(mix(channel,colors[tone+1][k],amount)));
    const light=.21*rgb[0]+.72*rgb[1]+.07*rgb[2]>135;
    stage.style.setProperty('--edition-bg','rgb('+rgb.join(' ')+')');
    stage.dataset.ink=light?'dark':'light';
    stage.style.setProperty('--edition-progress',String(progress));
    const table=mobileQuery.matches?mobile:desktop;
    const stop=stops.findIndex(point=>point>progress);
    const segment=stop===-1?stops.length-2:stop-1;
    const part=ease(clamp((progress-stops[segment])/(stops[segment+1]-stops[segment])));
    plates.forEach((plate,i)=>{
      const [x,y,width,scale,rotate,alpha]=table[i][segment].map((start,k)=>mix(start,table[i][segment+1][k],part));
      plate.style.setProperty('--x',x+'%');
      plate.style.setProperty('--y',y+'%');
      plate.style.setProperty('--width',width+'%');
      plate.style.setProperty('--scale',scale);
      plate.style.setProperty('--turn',rotate+'deg');
      plate.style.opacity=String(alpha);
    });
  }
  function jump(index) {
    const point=steps[index];
    if(motionQuery.matches){
      layoutAt(point);
      return;
    }
    const top=section.getBoundingClientRect().top+scrollY;
    const distance=Math.max(0,section.offsetHeight-window.innerHeight);
    window.scrollTo({top:top+Math.round(distance*point),behavior:'smooth'});
  }
  buttons.forEach((button,i)=>button.addEventListener('click',()=>jump(i)));
  function watch(){
    stopTracking?.();
    section.classList.toggle('edition-static',motionQuery.matches);
    if(motionQuery.matches){
      intro?.revert();
      entrance?.cancel();
      layoutAt(steps[Math.max(selected,0)]);
      return;
    }
    stopTracking=scroll(layoutAt,{target:section,offset:['start start','end end']});
  }
  motionQuery.addEventListener('change',watch);
  mobileQuery.addEventListener('change',()=>layoutAt(progress));
  layoutAt(0);
  watch();
  if(!motionQuery.matches){
    intro=createTimeline({defaults:{ease:'outCubic'},autoplay:false});
    intro.add(section.querySelectorAll('.edition-in, .edition-label'),{opacity:[.55,1],y:[13,0],duration:600,delay:stagger(90)});
    intro.play();
  }
  window.addEventListener('pagehide',()=>stopTracking?.());
  window.addEventListener('pageshow',event=>{if(event.persisted)watch();});
}
