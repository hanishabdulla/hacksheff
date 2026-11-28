/**
 * Deterministic, offline STEM widgets for Chalk's Ink-to-Interaction flow.
 *
 * Every document here is fully self-contained (inline CSS + vanilla Canvas 2D JavaScript), so it
 * runs inside the sandboxed widget iframe under a `default-src 'none'` CSP with zero network
 * access. The maths is fixed and verified in unit tests, which makes these the fallback whenever
 * Gemini is unavailable, slow, or keeps producing a broken widget.
 */

export type LocalSimulationId = 'calculus-derivative' | 'spur-gears' | 'wave-oscillation'

export interface LocalSimulation {
  id: LocalSimulationId
  title: string
  summary: string
  html: string
}

const COLORS = {
  paper: '#fffefa',
  ink: '#30343b',
  slate: '#465675',
  accent: '#8799b5',
  line: '#d6dae0',
  grid: '#eceef2',
  toolbar: '#f4f5f7',
  mistake: '#b5483b',
  correct: '#3f7d58',
  amber: '#b9832b',
}

const STYLE = `*{box-sizing:border-box}
html,body{margin:0;height:100%;overflow:hidden;background:${COLORS.paper};color:${COLORS.ink};font:13px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-user-select:none;user-select:none}
#app{display:flex;flex-direction:column;height:100%}
#stage{flex:1;min-height:0;display:flex}
#plot{position:relative;flex:1;min-width:0}
canvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:crosshair}
.hud{flex:none;width:176px;padding:10px 11px;border-left:1px solid ${COLORS.line};background:#fbfaf5;font-size:11.5px;font-variant-numeric:tabular-nums;overflow:hidden;display:flex;flex-direction:column;gap:5px}
.hud .row{display:flex;flex-wrap:wrap;justify-content:space-between;column-gap:8px}
.hud .row>:last-child{margin-left:auto}
.hud b{color:${COLORS.slate};font-weight:600}
.hud .bad{color:${COLORS.mistake};font-weight:600}
.hud .good{color:${COLORS.correct};font-weight:600}
.hud .muted{color:#6b7280}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;padding:6px 10px;border-top:1px solid ${COLORS.line};background:${COLORS.toolbar}}
.bar label{display:flex;align-items:center;gap:5px;font-size:11.5px;color:${COLORS.ink};white-space:nowrap}
.bar input[type=range]{width:80px;height:30px;margin:0;accent-color:${COLORS.slate};touch-action:pan-x}
.bar output{font-variant-numeric:tabular-nums;color:${COLORS.slate};font-weight:600}
.bar button{min-height:34px;padding:0 11px;border-radius:9px;border:1px solid #c9cfd8;background:${COLORS.paper};color:${COLORS.ink};font-family:inherit;font-size:12px;font-weight:600;cursor:pointer}
.bar button[aria-pressed=true]{background:${COLORS.slate};border-color:${COLORS.slate};color:${COLORS.paper}}
@media (max-width:440px){#stage{position:relative;display:block}#plot{position:absolute;inset:0}.hud{position:absolute;top:8px;left:8px;width:auto;max-width:62%;border:1px solid ${COLORS.line};border-radius:10px;background:rgba(255,254,250,.94)}}`

/** Canvas sizing, slider binding, number formatting and a clamped-dt animation loop. */
const COMMON = `var C=${JSON.stringify(COLORS)};
var canvas=document.getElementById('c'),ctx=canvas.getContext('2d'),hud=document.getElementById('hud');
var W=1,H=1;
function resize(){var r=canvas.getBoundingClientRect(),d=window.devicePixelRatio||1;W=Math.max(1,r.width);H=Math.max(1,r.height);canvas.width=Math.round(W*d);canvas.height=Math.round(H*d);ctx.setTransform(d,0,0,d,0,0);}
window.addEventListener('resize',resize);
if(window.ResizeObserver){new ResizeObserver(resize).observe(canvas);}
resize();
function $(id){return document.getElementById(id);}
function clamp(v,a,b){return Math.min(b,Math.max(a,v));}
function fmt(n,d){d=d===undefined?2:d;if(!isFinite(n))return '—';if(Math.abs(n)<0.5*Math.pow(10,-d))n=0;return n.toFixed(d).replace('-','\\u2212');}
function bindRange(id,show,on){var el=$(id),out=$(id+'-v');function u(){var v=parseFloat(el.value);out.textContent=show(v);on(v);}el.addEventListener('input',u);u();return{el:el,set:function(v){el.value=String(v);out.textContent=show(parseFloat(el.value));}};}
function toggle(id,on){var el=$(id);el.addEventListener('click',function(){var v=el.getAttribute('aria-pressed')!=='true';el.setAttribute('aria-pressed',String(v));on(v,el);});return el;}
function pointer(e){var r=canvas.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top};}
function loop(step){var last=performance.now();function f(now){var dt=Math.min(0.033,Math.max(0,(now-last)/1000));last=now;step(dt);requestAnimationFrame(f);}requestAnimationFrame(f);}
function arrow(x0,y0,x1,y1,color,width){var a=Math.atan2(y1-y0,x1-x0),l=Math.hypot(x1-x0,y1-y0);if(l<2)return;ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=width||2;ctx.beginPath();ctx.moveTo(x0,y0);ctx.lineTo(x1,y1);ctx.stroke();var h=Math.min(10,l*0.5);ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x1-h*Math.cos(a-0.45),y1-h*Math.sin(a-0.45));ctx.lineTo(x1-h*Math.cos(a+0.45),y1-h*Math.sin(a+0.45));ctx.closePath();ctx.fill();}
`

function documentFor(title: string, controls: string, script: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body><div id="app"><div id="stage"><div id="plot"><canvas id="c" aria-label="${title}"></canvas></div><aside class="hud" id="hud" aria-live="polite"></aside></div><div class="bar">${controls}</div></div><script>${COMMON}${script}</script></body></html>`
}

const range = (id: string, label: string, min: number, max: number, step: number, value: number) =>
  `<label for="${id}">${label}<input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${value}"><output id="${id}-v"></output></label>`

/** f(x) = x³ − 3x² + 2x with its true derivative and the classic student slip 3x² − 3x + 2. */
export const calculusModel = {
  f: (x: number) => x ** 3 - 3 * x ** 2 + 2 * x,
  derivative: (x: number) => 3 * x ** 2 - 6 * x + 2,
  mistakenDerivative: (x: number) => 3 * x ** 2 - 3 * x + 2,
  criticalPoints: [1 - 1 / Math.sqrt(3), 1 + 1 / Math.sqrt(3)],
}

function calculusHtml(): string {
  const controls = [
    range('x', 'Tangent at x', -0.6, 2.6, 0.01, 0.2),
    '<button id="play" aria-pressed="false">Sweep</button>',
    '<button id="cmp" aria-pressed="false">Compare student f′</button>',
    '<button id="crv" aria-pressed="false">Show f′(x)</button>',
  ].join('')
  const script = `
var X0=-0.8,X1=2.8,Y0=-2.2,Y1=2.2,PAD=30;
function f(x){return x*x*x-3*x*x+2*x;}
function df(x){return 3*x*x-6*x+2;}
function dw(x){return 3*x*x-3*x+2;}
var crit=[1-1/Math.sqrt(3),1+1/Math.sqrt(3)];
var s={x:0.2,compare:false,curve:false,play:false,dir:1,drag:false};
function sx(x){return PAD+(x-X0)/(X1-X0)*(W-2*PAD);}
function sy(y){return H-PAD-(y-Y0)/(Y1-Y0)*(H-2*PAD);}
function wx(px){return X0+(px-PAD)/(W-2*PAD)*(X1-X0);}
var xr=bindRange('x',function(v){return fmt(v);},function(v){s.x=v;});
toggle('play',function(v){s.play=v;});
toggle('cmp',function(v){s.compare=v;});
toggle('crv',function(v){s.curve=v;});
function setX(v){v=clamp(v,-0.6,2.6);for(var i=0;i<crit.length;i++){if(Math.abs(v-crit[i])<0.03)v=crit[i];}s.x=v;xr.set(Math.round(v*100)/100);}
canvas.addEventListener('pointerdown',function(e){s.drag=true;s.play=false;$('play').setAttribute('aria-pressed','false');canvas.setPointerCapture(e.pointerId);setX(wx(pointer(e).x));});
canvas.addEventListener('pointermove',function(e){if(s.drag)setX(wx(pointer(e).x));});
function end(){s.drag=false;}
canvas.addEventListener('pointerup',end);canvas.addEventListener('pointercancel',end);
function plot(fn,color,width,dash){ctx.strokeStyle=color;ctx.lineWidth=width;ctx.setLineDash(dash||[]);ctx.beginPath();var n=220;for(var i=0;i<=n;i++){var x=X0+(X1-X0)*i/n,px=sx(x),py=sy(fn(x));if(i===0)ctx.moveTo(px,py);else ctx.lineTo(px,py);}ctx.stroke();ctx.setLineDash([]);}
function tangent(slope,color,dash){var x=s.x,y=f(x),d=1.1;ctx.strokeStyle=color;ctx.lineWidth=2;ctx.setLineDash(dash||[]);ctx.beginPath();ctx.moveTo(sx(x-d),sy(y-slope*d));ctx.lineTo(sx(x+d),sy(y+slope*d));ctx.stroke();ctx.setLineDash([]);}
function grid(){ctx.lineWidth=1;ctx.strokeStyle=C.grid;for(var gx=Math.ceil(X0*2)/2;gx<=X1;gx+=0.5){ctx.beginPath();ctx.moveTo(sx(gx),sy(Y0));ctx.lineTo(sx(gx),sy(Y1));ctx.stroke();}for(var gy=Math.ceil(Y0*2)/2;gy<=Y1;gy+=0.5){ctx.beginPath();ctx.moveTo(sx(X0),sy(gy));ctx.lineTo(sx(X1),sy(gy));ctx.stroke();}
ctx.strokeStyle=C.accent;ctx.lineWidth=1.3;ctx.beginPath();ctx.moveTo(sx(X0),sy(0));ctx.lineTo(sx(X1),sy(0));ctx.moveTo(sx(0),sy(Y0));ctx.lineTo(sx(0),sy(Y1));ctx.stroke();
ctx.fillStyle='#6b7280';ctx.font='11px -apple-system,sans-serif';ctx.textAlign='center';for(var t=0;t<=2;t++){ctx.fillText(String(t),sx(t),sy(0)+14);}ctx.textAlign='right';for(var u=-2;u<=2;u++){if(u!==0)ctx.fillText(String(u).replace('-','\\u2212'),sx(0)-5,sy(u)+4);}ctx.textAlign='left';}
function draw(){ctx.clearRect(0,0,W,H);ctx.fillStyle=C.paper;ctx.fillRect(0,0,W,H);grid();
ctx.save();ctx.beginPath();ctx.rect(PAD,PAD,W-2*PAD,H-2*PAD);ctx.clip();
if(s.curve){plot(df,C.slate,1.6,[6,5]);if(s.compare)plot(dw,C.mistake,1.6,[2,4]);}
plot(f,C.ink,2.6);
for(var r=0;r<=2;r++){ctx.strokeStyle=C.ink;ctx.fillStyle=C.paper;ctx.lineWidth=1.5;ctx.beginPath();ctx.arc(sx(r),sy(0),4,0,7);ctx.fill();ctx.stroke();}
for(var i=0;i<crit.length;i++){var cx=sx(crit[i]),cy=sy(f(crit[i]));ctx.fillStyle=C.correct;ctx.beginPath();ctx.arc(cx,cy,5,0,7);ctx.fill();ctx.font='11px -apple-system,sans-serif';ctx.fillText((i===0?'max ':'min ')+'('+fmt(crit[i])+', '+fmt(f(crit[i]))+')',cx+8,cy+(i===0?-8:16));}
if(s.compare)tangent(dw(s.x),C.mistake,[7,5]);
tangent(df(s.x),C.slate);
var px=sx(s.x),py=sy(f(s.x));ctx.fillStyle='rgba(70,86,117,.16)';ctx.beginPath();ctx.arc(px,py,14,0,7);ctx.fill();ctx.fillStyle=C.slate;ctx.beginPath();ctx.arc(px,py,6.5,0,7);ctx.fill();
ctx.restore();
ctx.fillStyle=C.ink;ctx.font='italic 12px Georgia,serif';ctx.textAlign='right';ctx.fillText('f(x) = x\\u00b3 \\u2212 3x\\u00b2 + 2x',W-PAD-4,H-PAD-8);ctx.textAlign='left';
var m=df(s.x),w=dw(s.x),flat=Math.abs(m)<0.02;
var html='<div class="row"><span>x</span><b>'+fmt(s.x)+'</b></div>'+
'<div class="row"><span>f(x)</span><b>'+fmt(f(s.x),3)+'</b></div>'+
'<div class="row"><span>f\\u2032(x) = 3x\\u00b2\\u22126x+2</span><b class="'+(flat?'good':'')+'">'+fmt(m,3)+'</b></div>';
if(s.compare)html+='<div class="row"><span class="bad">student 3x\\u00b2\\u22123x+2</span><span class="bad">'+fmt(w,3)+'</span></div><div class="muted">d/dx(\\u22123x\\u00b2) = \\u22126x, not \\u22123x. The student f\\u2032 has no real roots, so it misses both turning points.</div>';
html+='<div class="row muted"><span>turning points</span><span>x \\u2248 '+fmt(crit[0],3)+', '+fmt(crit[1],3)+'</span></div>';
if(flat)html+='<div class="good">Tangent is horizontal: f\\u2032(x) = 0</div>';
hud.innerHTML=html;}
loop(function(dt){if(s.play){var v=s.x+s.dir*0.45*dt;if(v>2.6||v<-0.6){s.dir*=-1;v=clamp(v,-0.6,2.6);}s.x=v;xr.set(Math.round(v*100)/100);}draw();});`
  return documentFor('Derivative & tangent explorer', controls, script)
}

/** Ideal spur gear pair: ω₁/ω₂ = N₂/N₁ and, without losses, T₂/T₁ = N₂/N₁. */
export function gearRatios(n1: number, n2: number, inputRpm: number, inputTorque: number) {
  const ratio = n2 / n1
  return {
    ratio,
    outputRpm: inputRpm / ratio,
    outputTorque: inputTorque * ratio,
    inputPowerW: inputTorque * ((inputRpm * 2 * Math.PI) / 60),
  }
}

function gearsHtml(): string {
  const controls = [
    range('n1', 'Driver N₁', 8, 48, 1, 20),
    range('n2', 'Driven N₂', 8, 72, 1, 40),
    range('w1', 'ω₁', 5, 120, 1, 60),
    range('t1', 'T₁', 1, 50, 1, 10),
    '<button id="run" aria-pressed="true">Motor on</button>',
    '<button id="reset">Reset</button>',
  ].join('')
  const script = `
var s={n1:20,n2:40,rpm:60,torque:10,run:true,th1:0,drag:null};
var r1=bindRange('n1',function(v){return v+' teeth';},function(v){s.n1=v;});
var r2=bindRange('n2',function(v){return v+' teeth';},function(v){s.n2=v;});
var rw=bindRange('w1',function(v){return v+' rpm';},function(v){s.rpm=v;});
var rt=bindRange('t1',function(v){return v+' N\\u00b7m';},function(v){s.torque=v;});
var runBtn=toggle('run',function(v,el){s.run=v;el.textContent=v?'Motor on':'Motor off';});
$('reset').addEventListener('click',function(){s.n1=20;s.n2=40;s.rpm=60;s.torque=10;s.th1=0;r1.set(20);r2.set(40);rw.set(60);rt.set(10);});
function layout(){var m=Math.max(1.5,Math.min((W-30)/(s.n1+s.n2+2),(H-48)/(Math.max(s.n1,s.n2)+2)));var ra1=m*(s.n1/2+1),d=m*(s.n1+s.n2)/2;var x1=(W-m*(s.n1+s.n2+2))/2+ra1;return{m:m,x1:x1,x2:x1+d,y:(H-22)/2+4};}
function th2(){return Math.PI+Math.PI/s.n2-s.th1*s.n1/s.n2;}
function gear(cx,cy,N,m,theta,fill){var rp=m*N/2,ra=rp+m,rr=Math.max(rp-1.25*m,rp*0.45),step=2*Math.PI/N;ctx.beginPath();for(var i=0;i<N;i++){var a=theta+i*step;var p=[[rr,a-step*0.5],[rr,a-step*0.27],[ra,a-step*0.15],[ra,a+step*0.15],[rr,a+step*0.27]];for(var j=0;j<p.length;j++){var x=cx+p[j][0]*Math.cos(p[j][1]),y=cy+p[j][0]*Math.sin(p[j][1]);if(i===0&&j===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);}}ctx.closePath();ctx.fillStyle=fill;ctx.fill();ctx.strokeStyle=C.ink;ctx.lineWidth=1.4;ctx.stroke();
ctx.setLineDash([3,4]);ctx.strokeStyle='rgba(48,52,59,.35)';ctx.beginPath();ctx.arc(cx,cy,rp,0,7);ctx.stroke();ctx.setLineDash([]);
ctx.fillStyle=C.paper;ctx.beginPath();ctx.arc(cx,cy,Math.max(5,rr*0.32),0,7);ctx.fill();ctx.stroke();
ctx.strokeStyle=C.amber;ctx.lineWidth=3;ctx.beginPath();ctx.moveTo(cx+Math.cos(theta)*rr*0.36,cy+Math.sin(theta)*rr*0.36);ctx.lineTo(cx+Math.cos(theta)*rr*0.92,cy+Math.sin(theta)*rr*0.92);ctx.stroke();
ctx.fillStyle=C.ink;ctx.beginPath();ctx.arc(cx,cy,3,0,7);ctx.fill();}
function spin(cx,cy,r,dir){ctx.strokeStyle=C.slate;ctx.lineWidth=1.6;var a0=-Math.PI*0.75,a1=-Math.PI*0.25;ctx.beginPath();ctx.arc(cx,cy,r,a0,a1,false);ctx.stroke();var a=dir>0?a1:a0,x=cx+r*Math.cos(a),y=cy+r*Math.sin(a),t=a+(dir>0?Math.PI/2:-Math.PI/2);arrow(x-8*Math.cos(t),y-8*Math.sin(t),x,y,C.slate,1.6);}
function angleAt(g,p){return Math.atan2(p.y-g.y,p.x-g.x);}
canvas.addEventListener('pointerdown',function(e){var p=pointer(e),L=layout(),d1=Math.hypot(p.x-L.x1,p.y-L.y),d2=Math.hypot(p.x-L.x2,p.y-L.y);var hit=d1<L.m*(s.n1/2+1.5)?1:d2<L.m*(s.n2/2+1.5)?2:0;if(!hit)return;canvas.setPointerCapture(e.pointerId);s.drag={gear:hit,last:angleAt({x:hit===1?L.x1:L.x2,y:L.y},p)};});
canvas.addEventListener('pointermove',function(e){if(!s.drag)return;var L=layout(),c={x:s.drag.gear===1?L.x1:L.x2,y:L.y},a=angleAt(c,pointer(e)),da=a-s.drag.last;if(da>Math.PI)da-=2*Math.PI;if(da<-Math.PI)da+=2*Math.PI;s.drag.last=a;s.th1+=s.drag.gear===1?da:-da*s.n2/s.n1;});
function end(){s.drag=null;}
canvas.addEventListener('pointerup',end);canvas.addEventListener('pointercancel',end);
loop(function(dt){if(s.run&&!s.drag)s.th1+=s.rpm*2*Math.PI/60*dt;
ctx.clearRect(0,0,W,H);ctx.fillStyle=C.paper;ctx.fillRect(0,0,W,H);var L=layout();
gear(L.x1,L.y,s.n1,L.m,s.th1,'rgba(70,86,117,.22)');gear(L.x2,L.y,s.n2,L.m,th2(),'rgba(135,153,181,.22)');
spin(L.x1,L.y,L.m*(s.n1/2+1.9),1);spin(L.x2,L.y,L.m*(s.n2/2+1.9),-1);
ctx.fillStyle=C.ink;ctx.font='600 11.5px -apple-system,sans-serif';ctx.textAlign='center';ctx.fillText('driver N\\u2081 = '+s.n1,L.x1,L.y+L.m*(s.n1/2+1)+15);ctx.fillText('driven N\\u2082 = '+s.n2,L.x2,L.y+L.m*(s.n2/2+1)+15);ctx.textAlign='left';
var ratio=s.n2/s.n1,w2=s.rpm/ratio,t2=s.torque*ratio,p=s.torque*s.rpm*2*Math.PI/60,kind=ratio>1.0001?'reduction':ratio<0.9999?'overdrive':'equal speed';
hud.innerHTML='<div class="row"><span>\\u03c9\\u2081/\\u03c9\\u2082 = N\\u2082/N\\u2081</span><b>'+fmt(ratio)+' : 1 ('+kind+')</b></div>'+
'<div class="row"><span>\\u03c9\\u2082 = \\u03c9\\u2081\\u00b7N\\u2081/N\\u2082</span><b>'+fmt(w2,1)+' rpm</b></div>'+
'<div class="row"><span>T\\u2082 = T\\u2081\\u00b7N\\u2082/N\\u2081</span><b>'+fmt(t2,1)+' N\\u00b7m</b></div>'+
'<div class="row muted"><span>power in = out (ideal)</span><span>'+fmt(p,1)+' W</span></div>'+
'<div class="muted">Meshing gears turn opposite ways. Drag either gear to turn it.</div>';});`
  return documentFor('Spur gear ratio & torque', controls, script)
}

/** Transverse travelling wave y(x,t) = A sin(kx − ωt + φ) and its particle velocity ∂y/∂t. */
export function waveState(A: number, f: number, phase: number, wavelength: number, x: number, t: number) {
  const k = (2 * Math.PI) / wavelength,
    w = 2 * Math.PI * f,
    arg = k * x - w * t + phase
  return {
    y: A * Math.sin(arg),
    velocity: -A * w * Math.cos(arg),
    waveSpeed: f * wavelength,
  }
}

function waveHtml(): string {
  const controls = [
    range('amp', 'Amplitude A', 0.1, 1, 0.05, 0.6),
    range('freq', 'Frequency f', 0.1, 3, 0.05, 1),
    range('ph', 'Phase φ', 0, 6.28, 0.01, 0),
    '<button id="run" aria-pressed="true">Playing</button>',
    '<button id="slow" aria-pressed="false">Slow motion</button>',
  ].join('')
  const script = `
var LAMBDA=2,XMAX=6,YMAX=1.25,PAD=30;
var s={A:0.6,f:1,ph:0,t:0,run:true,slow:false,xp:1.5,drag:false};
bindRange('amp',function(v){return fmt(v)+' m';},function(v){s.A=v;});
bindRange('freq',function(v){return fmt(v)+' Hz';},function(v){s.f=v;});
bindRange('ph',function(v){return fmt(v/Math.PI)+'\\u03c0';},function(v){s.ph=v;});
toggle('run',function(v,el){s.run=v;el.textContent=v?'Playing':'Paused';});
toggle('slow',function(v){s.slow=v;});
function sx(x){return PAD+x/XMAX*(W-2*PAD);}
function sy(y){return H/2+6-y/YMAX*(H/2-PAD);}
function wx(px){return (px-PAD)/(W-2*PAD)*XMAX;}
function yAt(x){return s.A*Math.sin(2*Math.PI/LAMBDA*x-2*Math.PI*s.f*s.t+s.ph);}
function vAt(x){return -s.A*2*Math.PI*s.f*Math.cos(2*Math.PI/LAMBDA*x-2*Math.PI*s.f*s.t+s.ph);}
canvas.addEventListener('pointerdown',function(e){s.drag=true;canvas.setPointerCapture(e.pointerId);s.xp=clamp(wx(pointer(e).x),0,XMAX);});
canvas.addEventListener('pointermove',function(e){if(s.drag)s.xp=clamp(wx(pointer(e).x),0,XMAX);});
function end(){s.drag=false;}
canvas.addEventListener('pointerup',end);canvas.addEventListener('pointercancel',end);
loop(function(dt){if(s.run)s.t+=dt*(s.slow?0.25:1);
ctx.clearRect(0,0,W,H);ctx.fillStyle=C.paper;ctx.fillRect(0,0,W,H);
ctx.strokeStyle=C.grid;ctx.lineWidth=1;for(var gx=0;gx<=XMAX;gx+=0.5){ctx.beginPath();ctx.moveTo(sx(gx),sy(YMAX));ctx.lineTo(sx(gx),sy(-YMAX));ctx.stroke();}
ctx.strokeStyle=C.accent;ctx.beginPath();ctx.moveTo(sx(0),sy(0));ctx.lineTo(sx(XMAX),sy(0));ctx.stroke();
ctx.setLineDash([4,5]);ctx.strokeStyle='rgba(185,131,43,.7)';ctx.beginPath();ctx.moveTo(sx(0),sy(s.A));ctx.lineTo(sx(XMAX),sy(s.A));ctx.moveTo(sx(0),sy(-s.A));ctx.lineTo(sx(XMAX),sy(-s.A));ctx.stroke();ctx.setLineDash([]);
ctx.fillStyle=C.amber;ctx.font='11px -apple-system,sans-serif';ctx.fillText('+A',sx(XMAX)-18,sy(s.A)-4);ctx.fillText('\\u2212A',sx(XMAX)-18,sy(-s.A)+13);
ctx.strokeStyle=C.ink;ctx.lineWidth=2.6;ctx.beginPath();for(var i=0;i<=300;i++){var x=XMAX*i/300;if(i===0)ctx.moveTo(sx(x),sy(yAt(x)));else ctx.lineTo(sx(x),sy(yAt(x)));}ctx.stroke();
for(var b=0;b<=XMAX;b+=0.25){ctx.fillStyle='rgba(70,86,117,.35)';ctx.beginPath();ctx.arc(sx(b),sy(yAt(b)),2.2,0,7);ctx.fill();}
var by=sy(-YMAX)+2;ctx.strokeStyle=C.slate;ctx.lineWidth=1.3;ctx.beginPath();ctx.moveTo(sx(0.5),by);ctx.lineTo(sx(0.5+LAMBDA),by);ctx.moveTo(sx(0.5),by-5);ctx.lineTo(sx(0.5),by+5);ctx.moveTo(sx(0.5+LAMBDA),by-5);ctx.lineTo(sx(0.5+LAMBDA),by+5);ctx.stroke();ctx.fillStyle=C.slate;ctx.textAlign='center';ctx.fillText('\\u03bb = '+fmt(LAMBDA)+' m',sx(0.5+LAMBDA/2),by-4);ctx.textAlign='left';
var y=yAt(s.xp),v=vAt(s.xp),px=sx(s.xp),py=sy(y);
ctx.strokeStyle='rgba(63,125,88,.35)';ctx.beginPath();ctx.moveTo(px,sy(YMAX));ctx.lineTo(px,sy(-YMAX));ctx.stroke();
var vmax=Math.max(0.001,s.A*2*Math.PI*3),len=-v/vmax*(H/2-PAD)*0.9;arrow(px,py,px,py+len,C.correct,2.4);
ctx.fillStyle=C.correct;ctx.beginPath();ctx.arc(px,py,7,0,7);ctx.fill();
hud.innerHTML='<div><b>y = A sin(kx \\u2212 \\u03c9t + \\u03c6)</b></div>'+
'<div class="row"><span>v = f\\u03bb</span><b>'+fmt(s.f*LAMBDA)+' m/s</b></div>'+
'<div class="row"><span>\\u03c9 = 2\\u03c0f</span><b>'+fmt(2*Math.PI*s.f)+' rad/s</b></div>'+
'<div class="row"><span>particle x</span><b>'+fmt(s.xp)+' m</b></div><div class="row"><span>y</span><b>'+fmt(y)+' m</b></div>'+
'<div class="row"><span>v\\u1d67 = \\u2202y/\\u2202t</span><b class="good">'+fmt(v)+' m/s</b></div>'+
'<div class="muted">Each particle only moves up and down while the shape travels right. Drag to pick a particle.</div>';});`
  return documentFor('Wave & harmonic oscillation', controls, script)
}

const BUILDERS: Record<LocalSimulationId, { title: string; summary: string; html: () => string }> = {
  'calculus-derivative': {
    title: 'Derivative & tangent explorer',
    summary:
      'Drag the tangent along f(x) = x³ − 3x² + 2x, compare the true derivative 3x² − 6x + 2 with the common slip 3x² − 3x + 2, and find the turning points.',
    html: calculusHtml,
  },
  'spur-gears': {
    title: 'Spur gear ratio & torque',
    summary:
      'Change the driver and driven teeth to see ω₁/ω₂ = N₂/N₁ and the ideal torque multiplier T₂ = T₁·N₂/N₁ on meshing gears.',
    html: gearsHtml,
  },
  'wave-oscillation': {
    title: 'Wave & harmonic oscillation',
    summary:
      'Adjust amplitude, frequency and phase of y(x,t) = A sin(kx − ωt + φ) and watch a single particle’s vertical velocity.',
    html: waveHtml,
  },
}

export const LOCAL_SIMULATION_IDS = Object.keys(BUILDERS) as LocalSimulationId[]

export function buildLocalSimulation(id: LocalSimulationId): LocalSimulation {
  const builder = BUILDERS[id]
  return { id, title: builder.title, summary: builder.summary, html: builder.html() }
}

export function isLocalSimulationId(value: unknown): value is LocalSimulationId {
  return typeof value === 'string' && Object.hasOwn(BUILDERS, value)
}

const TOPICS: { id: LocalSimulationId; patterns: RegExp[] }[] = [
  {
    id: 'calculus-derivative',
    patterns: [
      /derivativ/, /differentiat/, /\btangent/, /\bslope/, /gradient/, /calculus/, /d\s*y?\s*\/\s*dx/,
      /f\s*['′’]\s*\(/, /critical point/, /stationary point/, /turning point/, /\bcubic/,
      /polynomial/, /x\s*(?:³|\^\s*3)/, /power rule/, /\bmaxim/, /\bminim/,
    ],
  },
  {
    id: 'spur-gears',
    patterns: [
      /\bgears?\b/, /gearing/, /gearbox/, /\bteeth\b/, /\btooth/, /\bspur\b/, /torque/, /\bmesh/,
      /\brpm\b/, /angular (?:speed|velocity)/, /speed ratio/, /reduction/, /\bdriver\b/, /\bdriven\b/,
      /pinion/, /n\s*[₁₂12]\s*\/\s*n/, /ω\s*[₁₂]/,
    ],
  },
  {
    id: 'wave-oscillation',
    patterns: [
      /\bwaves?\b/, /harmonic/, /oscillat/, /frequency/, /amplitude/, /wavelength/, /\bphase\b/,
      /\bsine\b/, /\bsin\s*\(/, /y\s*\(\s*x\s*,\s*t\s*\)/, /\bshm\b/, /standing wave/, /transverse/,
      /\bhz\b/, /ω\s*t/,
    ],
  },
]

const PENDULUM = /pendul|\bbob\b/

/** Pendulum requests belong to Chalk's validated 3D world, never to an HTML widget. */
export function mentionsPendulum(text: string): boolean {
  return PENDULUM.test(text.toLowerCase())
}

const score = (text: string, patterns: RegExp[]) =>
  patterns.reduce((sum, pattern) => sum + (pattern.test(text) ? 1 : 0), 0)

/**
 * Routes a request (and the text on the selected notes) to a verified offline widget. The prompt
 * outweighs the page text; pendulums are left to Chalk's validated 3D world.
 */
export function matchLocalSimulation(
  prompt: string,
  pageText = '',
  { minScore = 1 }: { minScore?: number } = {}
): LocalSimulation | null {
  const ask = prompt.toLowerCase(),
    notes = pageText.toLowerCase()
  if (PENDULUM.test(ask)) return null
  let best: { id: LocalSimulationId; promptScore: number; hits: number; total: number } | null = null
  for (const topic of TOPICS) {
    const promptScore = score(ask, topic.patterns),
      noteScore = score(notes, topic.patterns)
    const total = promptScore * 2 + noteScore
    if (total > 0 && (!best || total > best.total))
      best = { id: topic.id, promptScore, hits: promptScore + noteScore, total }
  }
  if (!best || best.hits < minScore || (PENDULUM.test(notes) && best.promptScore === 0)) return null
  return buildLocalSimulation(best.id)
}

const VISUAL_REQUEST =
  /\b(?:visuali[sz]\w*|visual|graph\w*|plot\w*|simulat\w*|interactive|widget|animat\w*|demo|sketch the curve|draw the curve|explorer?|play with|sim)\b/i
const NOT_A_WIDGET = /\b3d\b|pearce|inspection|exploded|cross-section|\bcad\b/i

/** Typed/quick-action requests asking Chalk to make something to see or play with. */
export function isVisualRequest(prompt: string): boolean {
  return VISUAL_REQUEST.test(prompt) && !NOT_A_WIDGET.test(prompt)
}

// ---------------------------------------------------------------------------------------------
// Offline mistake checking for polynomial derivative working (the 60-second demo).

const SUPERSCRIPT: Record<string, string> = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
}
const TO_SUPERSCRIPT = Object.fromEntries(Object.entries(SUPERSCRIPT).map(([k, v]) => [v, k]))

export function normalizeMath(text: string): string {
  return text
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (m) => '^' + [...m].map((c) => SUPERSCRIPT[c]).join(''))
    .replace(/[−–—]/g, '-')
    .replace(/[′’‘`]/g, "'")
    .replace(/\*\*/g, '^')
    .replace(/[*·×]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase()
}

type Polynomial = Map<number, number>

/** Parses a normalized single-variable polynomial such as `x^3-3x^2+2x`; null when unsure. */
export function parsePolynomial(expr: string): Polynomial | null {
  if (!expr) return null
  const terms = expr.replace(/-/g, '+-').split('+').filter(Boolean)
  if (!terms.length) return null
  const poly: Polynomial = new Map()
  for (const term of terms) {
    const m = /^(-?)(\d*\.?\d*)(x(?:\^(\d+))?)?$/.exec(term)
    if (!m || (!m[2] && !m[3])) return null
    const coefficient = (m[1] ? -1 : 1) * (m[2] ? Number(m[2]) : 1)
    if (!Number.isFinite(coefficient)) return null
    const power = m[3] ? (m[4] ? Number(m[4]) : 1) : 0
    poly.set(power, (poly.get(power) || 0) + coefficient)
  }
  return poly
}

function differentiate(poly: Polynomial): Polynomial {
  const out: Polynomial = new Map()
  for (const [p, c] of poly) if (p > 0 && c !== 0) out.set(p - 1, c * p)
  return out
}

const tidy = (n: number) => String(Math.round(n * 1000) / 1000)

function formatTerm(c: number, p: number, leading = true): string {
  const sign = c < 0 ? (leading ? '−' : ' − ') : leading ? '' : ' + '
  const a = Math.abs(c)
  const coefficient = p > 0 && a === 1 ? '' : tidy(a)
  const power = p > 1 ? [...String(p)].map((d) => TO_SUPERSCRIPT[d]).join('') : ''
  return `${sign}${coefficient}${p > 0 ? 'x' : ''}${power}`
}

export function formatPolynomial(poly: Polynomial): string {
  const terms = [...poly].filter(([, c]) => Math.abs(c) > 1e-12).sort((a, b) => b[0] - a[0])
  if (!terms.length) return '0'
  return terms.map(([p, c], i) => formatTerm(c, p, i === 0)).join('')
}

export interface DerivativeMistake {
  /** The original (unnormalized) line that holds the student's derivative. */
  studentLine: string
  functionText: string
  studentText: string
  correctText: string
  /** Term from f(x) whose derivative went wrong, e.g. `−3x²`. */
  sourceTerm: string
  wrongTerm: string
  correctTerm: string
  turningPoints: number[]
  hint: string
  correction: string
}

const DERIVATIVE_LINE = /(?:f'\(x\)|dy\/dx|y')=([^=;]+)/
const FUNCTION_LINE = /(?:^|[^'a-z])(?:f\(x\)|y)=([^=;]+)/

/** Finds a wrong polynomial derivative in notebook text; null when absent, unparseable or correct. */
export function findDerivativeMistake(text: string): DerivativeMistake | null {
  const lines = text.split(/\n+/).map((raw) => ({ raw: raw.trim(), norm: normalizeMath(raw) }))
  const derivativeLine = lines.find((l) => DERIVATIVE_LINE.test(l.norm))
  const functionLine = lines.find((l) => l !== derivativeLine && FUNCTION_LINE.test(l.norm))
  if (!derivativeLine || !functionLine) return null
  const fx = parsePolynomial(FUNCTION_LINE.exec(functionLine.norm)![1])
  const student = parsePolynomial(DERIVATIVE_LINE.exec(derivativeLine.norm)![1])
  if (!fx || !student) return null
  const correct = differentiate(fx)
  const powers = [...new Set([...correct.keys(), ...student.keys()])].sort((a, b) => b - a)
  const wrong = powers.find((p) => Math.abs((correct.get(p) || 0) - (student.get(p) || 0)) > 1e-9)
  if (wrong === undefined) return null
  const sourceCoefficient = fx.get(wrong + 1) || 0
  const sourceTerm = sourceCoefficient ? formatTerm(sourceCoefficient, wrong + 1) : ''
  const correctTerm = correct.get(wrong) ? formatTerm(correct.get(wrong)!, wrong) : '0'
  const wrongTerm = student.get(wrong) ? formatTerm(student.get(wrong)!, wrong) : ''
  const correctText = formatPolynomial(correct)
  // Real roots of a quadratic derivative are the stationary points.
  const a = correct.get(2) || 0,
    b = correct.get(1) || 0,
    c = correct.get(0) || 0
  const turningPoints: number[] = []
  if (powers.every((p) => p <= 2) && a !== 0 && b * b - 4 * a * c >= 0) {
    const root = Math.sqrt(b * b - 4 * a * c)
    turningPoints.push((-b - root) / (2 * a), (-b + root) / (2 * a))
    turningPoints.sort((x, y) => x - y)
  }
  return {
    studentLine: derivativeLine.raw,
    functionText: formatPolynomial(fx),
    studentText: formatPolynomial(student),
    correctText,
    sourceTerm,
    wrongTerm,
    correctTerm,
    turningPoints,
    hint: sourceTerm
      ? `Check the ${sourceTerm} term. What does the power rule give for its derivative?`
      : `Compare each term of f′(x) with the power rule applied to f(x).`,
    correction: sourceTerm
      ? `d/dx(${sourceTerm}) = ${correctTerm}, so f′(x) = ${correctText}.`
      : `f′(x) should be ${correctText}.`,
  }
}
