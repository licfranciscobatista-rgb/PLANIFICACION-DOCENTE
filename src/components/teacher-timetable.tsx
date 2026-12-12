'use client';

import { useEffect, useMemo, useState } from 'react';
import { CalendarClock, CalendarDays, Check, Clock3, LoaderCircle, Pencil, Plus, Save, Trash2, UsersRound, X } from 'lucide-react';
import type { Course, TeacherTimetable, TeacherTimetableEntry } from '@/lib/model';
import { apiPost, errorText, useRemote } from '@/lib/client';

const days=[['1','Lunes'],['2','Martes'],['3','Miércoles'],['4','Jueves'],['5','Viernes'],['6','Sábado'],['7','Domingo']] as const;
const newId=()=>globalThis.crypto?.randomUUID?.()??`slot-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export default function TeacherTimetablePanel({courses}:{courses:Course[]}){
  const remote=useRemote<TeacherTimetable>('teacher-timetable');
  const [entries,setEntries]=useState<TeacherTimetableEntry[]>([]);
  const [revision,setRevision]=useState(0);
  const [editing,setEditing]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{if(remote.data){setEntries(remote.data.entries);setRevision(remote.data.revision);setEditing(remote.data.entries.length===0);}},[remote.data]);

  const courseById=useMemo(()=>new Map(courses.map(course=>[course.id,course])),[courses]);
  const dirty=Boolean(remote.data)&&JSON.stringify(entries)!==JSON.stringify(remote.data?.entries??[]);
  const visibleDays=entries.some(entry=>entry.weekday>5)?days:days.slice(0,5);
  const courseCount=new Set(entries.map(entry=>entry.courseId)).size;
  const dayCount=new Set(entries.map(entry=>entry.weekday)).size;
  function patchEntry(id:string,patch:Partial<TeacherTimetableEntry>){setEntries(rows=>rows.map(row=>row.id===id?{...row,...patch}:row));setMessage('');setError('');}
  function add(){
    const firstCourse=courses[0];
    if(!firstCourse){setError('Primero crea un curso para asignar sus bloques.');return;}
    setEntries(rows=>[...rows,{id:newId(),weekday:1,startTime:'08:00',endTime:'09:00',courseId:firstCourse.id,block:1}]);
    setMessage('');setError('');
  }
  function cancel(){
    if(remote.data)setEntries(remote.data.entries);
    setEditing(false);setMessage('');setError('');
  }
  async function save(){
    if(!remote.data||!dirty)return;
    setBusy(true);setError('');setMessage('');
    try{
      const saved=await apiPost<TeacherTimetable>('teacher-timetable',{revision,entries});
      setEntries(saved.entries);setRevision(saved.revision);setEditing(false);remote.reload();
      setMessage('Horario guardado. El registro diario sugerirá el curso y bloque que corresponden.');
    }catch(cause){setError(errorText(cause));}finally{setBusy(false);}
  }

  return <section className="teacher-timetable-page" aria-labelledby="teacher-timetable-title">
    <header className="teacher-timetable-heading">
      <div><p className="eyebrow">CONFIGURACIÓN DEL DOCENTE</p><h1 id="teacher-timetable-title"><CalendarClock size={22}/> Mi jornada</h1><p className="muted">Organiza en un solo lugar los días y bloques de todos tus cursos. El registro diario usará este horario para sugerir dónde pasar lista.</p></div>
      {!editing?<button type="button" className="button secondary" onClick={()=>{setEditing(true);setMessage('');}} disabled={!courses.length||remote.loading}><Pencil size={16}/> Editar horario</button>:<div className="toolbar"><button type="button" className="button secondary" onClick={add} disabled={!courses.length||busy}><Plus size={15}/> Añadir franja</button><button type="button" className="button secondary" onClick={cancel} disabled={busy}><X size={15}/> Cancelar</button><button type="button" className="button primary" onClick={()=>void save()} disabled={busy||remote.loading||!dirty}>{busy?<LoaderCircle className="spin" size={15}/>:<Save size={15}/>} Guardar cambios</button></div>}
    </header>

    {remote.loading&&!remote.data?<div className="loading-state"><LoaderCircle className="spin"/> Cargando horario…</div>:!courses.length?<div className="empty-state"><h2>Primero crea tus cursos</h2><p>Después podrás distribuirlos por día y bloque desde Mi jornada.</p></div>:<>
      <section className="timetable-overview" aria-label="Resumen del horario semanal">
        <div className="timetable-summary-stats">
          <article><span><Clock3 size={15}/> Bloques semanales</span><strong>{entries.length}</strong></article>
          <article><span><UsersRound size={15}/> Cursos en el horario</span><strong>{courseCount}</strong></article>
          <article><span><CalendarDays size={15}/> Días con clases</span><strong>{dayCount}</strong></article>
        </div>
        <div className="teacher-week-grid">
          {visibleDays.map(([value,label])=>{
            const dayEntries=entries.filter(entry=>entry.weekday===Number(value)).sort((a,b)=>a.startTime.localeCompare(b.startTime)||a.block-b.block);
            return <section className="teacher-day-card" key={value} aria-labelledby={`teacher-day-${value}`}>
              <header><h2 id={`teacher-day-${value}`}>{label}</h2><span>{dayEntries.length} {dayEntries.length===1?'bloque':'bloques'}</span></header>
              {dayEntries.length?<ol>{dayEntries.map(entry=>{
                const course=courseById.get(entry.courseId);
                return <li key={entry.id}><time><strong>{entry.startTime}</strong><small>{entry.endTime}</small></time><div><strong>{course?.code??'Curso eliminado'}</strong><span>Bloque {entry.block}</span>{course?.name&&<small>{course.name}</small>}</div></li>;
              })}</ol>:<p className="teacher-day-empty">Sin clases programadas</p>}
            </section>;
          })}
        </div>
        {entries.length===0&&<div className="notice">Aún no hay franjas. {editing?<>Pulsa <strong>Añadir franja</strong> para distribuir tus cursos.</>:<>Pulsa <strong>Editar horario</strong> para distribuir tus cursos.</>}</div>}
      </section>

      {editing&&<section className="panel timetable-editor" aria-labelledby="timetable-editor-title">
        <div className="timetable-editor-heading"><div><p className="eyebrow">EDICIÓN SEMANAL</p><h2 id="timetable-editor-title">Franjas de la jornada</h2><p className="muted">Cada fila representa una clase programada. Si un día cambia, registra la excepción en Asistencia; no hace falta alterar este horario base.</p></div>{dirty&&<span className="pill provisional">Cambios sin guardar</span>}</div>
        {entries.length?<div className="table-wrap teacher-timetable-table-wrap"><table className="data-table teacher-timetable-table"><thead><tr><th>Día</th><th>Desde</th><th>Hasta</th><th>Curso</th><th>Bloque</th><th aria-label="Acciones"/></tr></thead><tbody>{entries.map(entry=><tr key={entry.id}><td><select aria-label={`Día de ${courseById.get(entry.courseId)?.code??'la franja'}`} value={entry.weekday} onChange={event=>patchEntry(entry.id,{weekday:Number(event.target.value)})}>{days.map(([day,label])=><option key={day} value={day}>{label}</option>)}</select></td><td><input aria-label="Hora inicial" type="time" value={entry.startTime} onChange={event=>patchEntry(entry.id,{startTime:event.target.value})}/></td><td><input aria-label="Hora final" type="time" value={entry.endTime} onChange={event=>patchEntry(entry.id,{endTime:event.target.value})}/></td><td><select aria-label="Curso de la franja" value={entry.courseId} onChange={event=>patchEntry(entry.id,{courseId:event.target.value})}>{courses.map(course=><option key={course.id} value={course.id}>{course.code} · {course.name}</option>)}</select></td><td><select aria-label="Bloque" value={entry.block} onChange={event=>patchEntry(entry.id,{block:Number(event.target.value)})}>{Array.from({length:12},(_,index)=><option key={index+1} value={index+1}>Bloque {index+1}</option>)}</select></td><td><button type="button" className="icon-button" aria-label={`Quitar franja del ${days[entry.weekday-1]?.[1]??'horario'}`} onClick={()=>{setEntries(rows=>rows.filter(row=>row.id!==entry.id));setMessage('');setError('');}}><Trash2 size={16}/></button></td></tr>)}</tbody></table></div>:<div className="empty-state compact"><h3>Añade tu primer bloque</h3><p>Elige el día, las horas, el curso y el bloque. El sistema usará esa relación al sugerir la lista.</p><button type="button" className="button secondary" onClick={add}><Plus size={15}/> Añadir primera franja</button></div>}
        {error&&<div className="notice warning" role="alert">{error}</div>}
        <p className="teacher-timetable-footnote"><Check size={14}/> El horario solo orienta la captura. La clase se confirma y la asistencia se guarda desde el registro diario.</p>
      </section>}
      {error&&!editing&&<div className="notice warning" role="alert">{error}</div>}
      {message&&<div className="notice success" role="status">{message}</div>}
    </>}
  </section>;
}
