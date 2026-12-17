// Original mono instruments. Render once per cue and reuse the buffer.
function instrument(name){
 const rate=24000, tau=2*Math.PI, data=new Float32Array(rate*9);
 let size=0;
 function voice(t,d,f,end,gain,type='bell',attack=.006){
  let phase=0,low=0;
  const from=Math.round(rate*t),n=Math.round(d*rate);
  size=Math.max(size,from+n);
  for(let i=0;i<n;i++){
   const x=i/n,sec=i/rate,amp=Math.min(1,sec/attack)*Math.pow(1-x,type==='pad'?1:2.2);
   const hz=f+(end-f)*Math.min(1,x*2);
   phase+=tau*hz/rate;
   let sample=Math.sin(phase);
   if(type==='bell')sample+=.32*Math.sin(phase*2.004)+.13*Math.sin(phase*3.01);
   if(type==='reed')sample+=.5*Math.sin(2*phase)+.35*Math.sin(phase*3)+.18*Math.sin(5*phase);
   if(type==='pad')sample+=.21*Math.sin(phase*1.006)+.13*Math.sin(phase*2);
   if(type==='noise'||type==='air'){
    const v=Math.random()*2-1;
    low+=(v-low)*Math.min(.98,hz/rate*5);
    sample=type==='air'?low:v-low
   }
   if(type==='ha'){
    sample=.13*Math.sin(phase);
    for(let j=2;j<=10;j++){
     const h=j*hz;
     sample+=Math.sin(phase*j)*(.55*Math.exp(-(((h-780)/230)**2))+.23*Math.exp(-(((h-1230)/260)**2)))/j*2
    }
    sample+=.08*(Math.random()-.5)
   }
   data[from+i]+=gain*amp*sample;
  }
 }
 const tone=(t,hz,g=.24,d=.3,type='bell')=>voice(t,d,hz,hz,g,type);
 const notes=(arr,step,g=.21,d=.44,start=0)=>arr.forEach((f,i)=>tone(start+i*step,f,g,d));
 function claps(start){
  for(let i=0;i<70;i++){
   const t=start+Math.random()*1.15,g=.23*Math.min(1,(1.2-t+start)*1.9);
   voice(t,.061,2000,3400,g,'air',.001);voice(t+.012,.055,3400,2400,g*.7,'noise',.001)
  }
 }
 function laugh(evil){
  for(let j=0;j<(evil?1:5);j++){
   const base=evil?152:193+32*j;
   for(let i=0;i<5;i++){
    const f=base*(1.1-i*.065+Math.random()*.07),t=j*.053+i*(evil?.19:.145+j*.006);
    voice(t,.08,1500,800,.065,'air');
    voice(t+.023,evil?.245:.155,f*1.26,f,evil?.39:.14,'ha',.023)
   }
  }
 }
 switch(name){
 case 'welcome':notes([523,659,784,1047,1568],.086,.16,.64);break;
 case 'click':voice(0,.09,430,780,.21,'sine');break;
 case 'join':voice(0,.18,340,920,.27);tone(.105,1050,.17);break;
 case 'count':tone(0,523,.26,.22);break;
 case 'go':notes([784,1047],.065);break;
 case 'card':voice(0,.16,600,4800,.31,'air',.045);voice(.084,.07,280,90,.3);break;
 case 'vote':voice(0,.105,1200,550,.18);tone(.048,824,.14,.13);break;
 case 'up':notes([659,988],.072,.2,.28);break;
 case 'down':voice(0,.23,390,136,.26,'sine');break;
 case 'tick':tone(0,980,.11,.058);break;
 case 'fast':tone(0,1150,.14,.055);tone(.19,1150,.11,.05);break;
 case 'buzz':voice(0,.4,165,103,.23,'reed');voice(.02,.38,170,108,.13,'reed');break;
 case 'drums':for(let i=0;i<15;i++){
  const t=.8*(1-((15-i)/15)**1.4);
  voice(t,.126,190,100,.09+i*.012);voice(t,.097,1900,2550,.09+i*.013,'air',.001)
 }break;
 case 'win':notes([659,830,988,1319],.08,.14,.42);claps(.1);break;
 case 'tie':voice(0,.24,350,630,.25,'reed');voice(.16,.37,510,245,.23,'reed');break;
 case 'final':notes([392,523,659,784,784,1047],.14,.2,.64);notes([523,659,784,1047],.035,.13,.96,.97);claps(.83);break;
 case 'back':notes([523,784],.115,.14,.46);break;
 case 'crowd':laugh(false);break;
 case 'evil':laugh(true);break;
 case 'fire':voice(0,.84,300,1500,.49,'air',.09);for(let i=0;i<42;i++)voice(Math.random()*.75,.055,2500,4500,.15,'noise',.001);voice(0,.6,114,61,.33,'sine');break;
 case 'crickets':for(const t of [0,.47])for(let i=0;i<4;i++)voice(t+i*.065,.056,3750,4000,.065,'sine');break;
 case 'lobby':{
  const chords=[[130.81,329.63,392,493.88],[110,261.63,329.63,392],[87.31,220,261.63,329.63],[98,246.94,293.66,440]];
  chords.forEach(([bass,a,b,c],i)=>{
   const t=2*i;
   for(const j of [0,1,1.5]){tone(t+j,bass,.17,.42,'pad');voice(t+j,.16,120,48,.16,'sine')}
   for(const j of [.5,1.5])voice(t+j,.085,1500,3800,.052,'noise');
   for(const j of [.25,1.25])for(const f of [a,b,c])tone(t+j,f,.05,.36,'pad');
   if(i%2===0)notes([b*2,c*2,b*2],.25,.048,.35,t+.5);
   else notes([a*2,b*2],.5,.052,.48,t+.25)
  });size=8*rate;break
 }
 }
 if(!size)throw Error('Unknown cue');
 for(let i=0;i<size;i++)data[i]=Math.tanh(data[i]*1.23);
 return data.slice(0,size)
}
const audioParty=(()=>{
 const defaults={fx:true,music:true,level:55};
 let prefs=defaults;
 try{prefs={...defaults,...JSON.parse(localStorage.getItem('party-audio-v1')||'{}')}}catch{}
 let ctx,master,loop,phase='',code='',index=-1,players=0,ready=false,muted=false;
 let deadline=0,lastTick=0,shown=0,rollUntil=0,rollTimer,started=false,streak=0,leader='';
 const cache=new Map(),playing=new Set(),$=id=>document.getElementById(id);
 const enabled=()=>prefs.level>0&&(prefs.music||prefs.fx);
 function labels(){
  const en=document.documentElement.lang==='en';
  $('sound').textContent=enabled()?(en?'🔊 Sound on':'🔊 צלילים פעילים'):(en?'🔇 Sound off':'🔇 צלילים כבויים');
  $('fxSwitch').checked=prefs.fx;$('musicSwitch').checked=prefs.music;
  $('level').value=prefs.level;$('value').textContent=prefs.level+'%';
  if(master)master.gain.setTargetAtTime(prefs.level/100,ctx.currentTime,.015)
 }
 function buffer(name){
  if(!cache.has(name)){
   const data=instrument(name),b=ctx.createBuffer(1,data.length,24000);
   b.getChannelData(0).set(data);cache.set(name,b)
  }return cache.get(name)
 }
 function play(name,wait=0){
  if(!ctx||muted||document.hidden||!enabled()||(name==='lobby'?!prefs.music:!prefs.fx))return;
  try{
   const src=ctx.createBufferSource();src.buffer=buffer(name);src.loop=name==='lobby';
   src.connect(master);src.onended=()=>{playing.delete(src);src.disconnect()};
   if(!src.loop)playing.add(src);src.start(ctx.currentTime+wait);return src
  }catch{}
 }
 function stopFx(){for(const src of playing)try{src.stop()}catch{}playing.clear()}
 function music(){
  const want=phase==='lobby'&&!document.hidden&&!muted&&prefs.music&&prefs.level;
  if(!want&&loop){loop.stop();loop=null}
  if(want&&!loop)loop=play('lobby')
 }
 function unlock(){
  if(!enabled())return;
  try{
   if(!ctx){
    ctx=new (window.AudioContext||window.webkitAudioContext)();
    master=ctx.createGain();master.gain.value=prefs.level/100;master.connect(ctx.destination)
   }
   if(ctx.state!=='running')ctx.resume().catch(()=>{});
   if(!ready){ready=true;if(phase===''||phase==='lobby')play('welcome')}
   music()
  }catch{}
 }
 function change(){
  const old=prefs.fx;
  prefs={fx:$('fxSwitch').checked,music:$('musicSwitch').checked,level:Number($('level').value)};
  try{localStorage.setItem('party-audio-v1',JSON.stringify(prefs))}catch{}
  const had=ready;
  if(!prefs.fx||!prefs.level)stopFx();unlock();labels();music();
  if(had&&!old&&prefs.fx)play('welcome')
 }
 function reset(){
  clearTimeout(rollTimer);rollUntil=0;phase=code=leader='';lastTick=streak=players=0;index=-1;started=false;stopFx();music()
 }
 function reconnect(blocked){const was=muted;muted=blocked;if(blocked)stopFx();music();if(was&&!blocked)play('back')}
 function count(s){
  if(s.phase!=='vote')return 0;
  return Math.max(0,Math.min(3,Math.ceil((deadline-Date.now()-30000)/1000)))
 }
 function reveal(s){
  rollUntil=0;
  const max=Math.max(...s.players.map(x=>x.count)),w=s.players.filter(x=>x.count===max);
  if(!max)play('crickets');else if(w.length>1)play('tie');else{
   play('win');
   const all=max===s.players.length;
   if(all)play('crowd',.35);
   if((s.streak??streak)===3)play('fire',all?1.32:.45);
   const burst=$('burst');if(burst&&!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches){
    for(let i=0;i<30;i++){
     const bit=document.createElement('i');burst.append(bit);
     bit.style.cssText='left:'+Math.random()*100+'%;background:'+['#edd03a','#27e1ca','#ff69b4','#b697ff'][i%4]+';animation-delay:'+Math.random()*.24+'s';
     bit.onanimationend=()=>bit.remove()
    }
   }
  }
 }
 function round(s){
  if(started)return;
  started=true;if(s.index===0)play('go');play('card',.085);
  if(s.question.category.startsWith('🔥'))play('evil',.24)
 }
 function frame(s,rerender){
  if(s.code!==code){reset();code=s.code}
  if(s.phase==='lobby'&&players>0&&s.players.length>players)play('join');
  players=s.players.length;
  if(phase!==s.phase||index!==s.index){
   const old=phase;phase=s.phase;index=s.index;clearTimeout(rollTimer);rollUntil=0;music();
   if(phase==='vote'){
    deadline=s.localDeadline||s.deadline;lastTick=shown=0;started=false;
    if(!count(s))round(s)
   }
   if(phase==='result'){
    const top=Math.max(...s.players.map(p=>p.count)),best=s.players.filter(p=>p.count===top);
    const winner=top&&best.length===1?best[0].key:'';
    streak=winner?(winner===leader?streak+1:1):0;leader=winner;
    if(old==='vote'){
     const timeout=s.timedOut||(!s.received&&Date.now()>=deadline);
     if(timeout)play('buzz');play('drums',timeout?.25:0);
     rollUntil=Date.now()+(timeout?1090:840);
     rollTimer=setTimeout(()=>{reveal(s);rerender()},Math.max(0,rollUntil-Date.now()))
    }
   }
   if(phase==='end')play('final')
  }
  return rollUntil>0
 }
 function tick(s,rerender){
  if(!s||phase!=='vote'||s.phase!=='vote')return;
  const n=count(s);
  if(n){
   if(n!==shown){shown=n;play('count')}
   if($('countdown'))$('countdown').textContent=n;
   return
  }
  if(!started){round(s);rerender();return}
  const remaining=Math.ceil((deadline-Date.now())/1000);
  if(!s.voted&&remaining>0&&remaining<=5&&remaining!==lastTick){lastTick=remaining;play(remaining<=2?'fast':'tick')}
 }
 function init(){
  labels();
  document.addEventListener('click',ev=>{
   const b=ev.target.closest('button');
   unlock();if(!b||b.disabled||b.closest('#audioSettings'))return;
   if(b.closest('.players'))play('vote');
   else if(b.closest('.opinion'))play(b.classList.contains('middle')?'click':b===b.parentElement.lastElementChild?'down':'up');
   else play('click')
  },true);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stopFx();music()});
  window.addEventListener('pagehide',()=>{stopFx();if(loop){loop.stop();loop=null}});
  window.addEventListener('pageshow',music)
 }
 return {init,change,frame,count,tick,reset,reconnect}
})();
