/** Local PCM-only authoring utility. Keeps existing genuine narration bytes; never calls a model. */
import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {LESSONS} from '../src/lessons/definitions.ts'
const root=new URL('../',import.meta.url),file=new URL('public/lessons/audio/manifest.json',root)
const manifest=JSON.parse(await readFile(file,'utf8'))
let clips=0,cues=0,aligned=0
for(const lesson of Object.values(LESSONS))for(const segment of lesson.segments){
 const clip=manifest.clips[`${lesson.id}:${segment.id}`]
 if(!clip||clip.textHash!==createHash('sha256').update(segment.text).digest('hex'))throw new Error(`Narration text changed: ${lesson.id}:${segment.id}. Generate only this changed clip first.`)
 const beats=segment.beats?.length?segment.beats:[{text:segment.text,at:0,end:1}]
 const bytes=await readFile(new URL('public'+clip.url,root)),samples=(bytes.length-44)/2,rate=bytes.readUInt32LE(24),frame=Math.floor(rate*.02)
 const rms=[]
 for(let from=0;from+frame<samples;from+=frame){let sum=0;for(let i=from;i<from+frame;i++){const value=bytes.readInt16LE(44+i*2);sum+=value*value}rms.push(Math.sqrt(sum/frame))}
 const sorted=[...rms].sort((a,b)=>a-b),threshold=Math.max(35,Math.min(240,sorted[Math.floor(sorted.length*.18)]||90)),quiet=[]
 for(let i=0;i<rms.length;i++){if(rms[i]>threshold)continue;const start=i;while(i+1<rms.length&&rms[i+1]<=threshold)i++;if(i-start>=4)quiet.push((start+i+1)/2*.02)}
 const boundaries=[0]
 for(let index=1;index<beats.length;index++){
  const wanted=beats[index].at*clip.duration,min=boundaries[index-1]+.8,max=clip.duration-(beats.length-index)*.8
  const candidates=quiet.filter(time=>time>min&&time<max&&Math.abs(time-wanted)<Math.min(2.2,clip.duration/beats.length*.7))
  const best=candidates.sort((a,b)=>Math.abs(a-wanted)-Math.abs(b-wanted))[0]
  boundaries.push(best??Math.max(min,Math.min(max,wanted)));if(best!==undefined)aligned++
 }
 clip.cues=beats.map((beat,index)=>({text:beat.text,start:Number(boundaries[index].toFixed(3)),end:Number((boundaries[index+1]??clip.duration).toFixed(3))}))
 clip.cueMethod='Authored sentence beats, aligned to local PCM pauses; not provider word timestamps.'
 clips++;cues+=beats.length
}
await writeFile(file,JSON.stringify(manifest,null,2)+'\n')
console.log(JSON.stringify({clips,cues,boundariesAlignedToPcmPauses:aligned,audioRegenerated:0}))
