import type { LessonSegment } from './definitions'
/** Keep the core concepts and writing cues; discard repeat/setup sentences. */
export function conciseBeats(segment: LessonSegment) {
 const beats=segment.beats||[{text:segment.text,at:0,end:1}]
 if(segment.id==='launch')return beats.slice(0,2).map((beat,index)=>({...beat,index}))
 const limit=Math.max(2,Math.ceil(beats.length*.7)),keep=new Set([0,beats.length-1])
 const ranked=beats.map((_,index)=>({index,score:segment.actions.filter(a=>a.beat===index).reduce((sum,a)=>sum+(a.kind==='note'?4:1),0)})).sort((a,b)=>b.score-a.score||a.index-b.index)
 for(const {index} of ranked){if(keep.size>=limit)break;keep.add(index)}
 return beats.flatMap((beat,index)=>keep.has(index)?[{...beat,index}]:[])
}
