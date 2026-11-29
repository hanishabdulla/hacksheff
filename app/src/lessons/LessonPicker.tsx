import { useState } from 'react'
import { LESSON_IDS, LESSON_PAGE_NAMES, type LessonId } from './catalog'
import './picker.css'
export function LessonPicker({ label, onAdd }: { label: string; onAdd: (ids: LessonId[]) => void }) {
  const [selected, setSelected] = useState<LessonId[]>([...LESSON_IDS])
  return <fieldset className="lesson-picker">
    <legend>Choose prepared pages</legend>
    <div className="lesson-picker-options">{LESSON_IDS.map(id => <label key={id}>
      <input type="checkbox" checked={selected.includes(id)} onChange={event => setSelected(current => event.target.checked ? [...current, id] : current.filter(value => value !== id))} />
      {LESSON_PAGE_NAMES[id]}
    </label>)}</div>
    <button type="button" disabled={!selected.length} onClick={() => onAdd(LESSON_IDS.filter(id => selected.includes(id)))}>{label} ({selected.length})</button>
    <small>Existing pages and edits are kept. You can also add blank pages.</small>
  </fieldset>
}
