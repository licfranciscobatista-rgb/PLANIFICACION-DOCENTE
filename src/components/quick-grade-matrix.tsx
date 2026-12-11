'use client';

import { useEffect, useMemo, useState, type ClipboardEvent, type FormEvent } from 'react';
import { Check, ClipboardPaste, LoaderCircle, Plus, Save, Tag, Trash2 } from 'lucide-react';
import type { ActivityCategoryKey, Course } from '@/lib/model';
import { apiPost, errorText, useRemote } from '@/lib/client';
import { parsePeriodScorePaste } from '@/lib/period-sheet-paste';

type QuickColumn={id:string;label:string;maxPoints:number;activityId:string|null;title:string|null;category:string|null;partNumber:number|null;partLinked:boolean};
type QuickBatch={id:string;title:string;revision:number;createdAt:string;updatedAt:string;columns:QuickColumn[];scores:Record<string,Record<string,number|null>>};
type QuickData={course:{id:string;code:string;name:string};period:string;periodDates:{start:string;end:string};categories:{key:string;label:string}[];students:{id:string;number:number;name:string}[];activities:{id:string;title:string;category:string;maxPoints:number}[];linkedPartCount:number;batches:QuickBatch[]};
type DraftColumn={id?:string;label:string;maxPoints:number;partNumber:number|null};
type ColumnHeader={label:string;maxPoints:number;partNumber:number|null};

const periodNames:Record<string,string>={P1:'Primer período',P2:'Segundo período',P3:'Tercer período',P4:'Cuarto período'};
const categoryNames:Record<string,string>={exam:'Examen',participation:'Participación',notebook:'Libreta',sequence:'Secuencia',homework:'Tarea',extra:'Puntos extra'};
const fmt=(value:number)=>new Intl.NumberFormat('es-DO',{maximumFractionDigits:2}).format(value);

export function QuickGradeMatrix({course,period:initialPeriod}:{course:Course;period:string}){
 const [period,setPeriod]=useState(initialPeriod);
 const remote=useRemote<QuickData>('quick-grades',{courseId:course.id,period});
 const [createOpen,setCreateOpen]=useState(false);
 const [addColumnOpen,setAddColumnOpen]=useState(false);
 const [addColumnDraft,setAddColumnDraft]=useState<DraftColumn>({label:'',maxPoints:5,partNumber:null});
 const [title,setTitle]=useState('');
 const [newColumns,setNewColumns]=useState<DraftColumn[]>([
  {label:'Participación',maxPoints:10,partNumber:null},
  {label:'Examen',maxPoints:10,partNumber:null},
  {label:'Libreta',maxPoints:10,partNumber:null},
  {label:'Columna 1',maxPoints:10,partNumber:null},
 ]);
 const [batchId,setBatchId]=useState('');
 const [scores,setScores]=useState<Record<string,Record<string,number|null>>>({});
 const [savedScores,setSavedScores]=useState('');
 const [headerDraft,setHeaderDraft]=useState<Record<string,ColumnHeader>>({});
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');
 const [resolveColumn,setResolveColumn]=useState('');
 const [useExisting,setUseExisting]=useState(false);
 const [resolveTitle,setResolveTitle]=useState('');
 const [resolveCategory,setResolveCategory]=useState<ActivityCategoryKey>('exam');
 const [resolveDate,setResolveDate]=useState('');
 const [resolveActivityId,setResolveActivityId]=useState('');

 const batch=remote.data?.batches.find(item=>item.id===batchId)??remote.data?.batches[0];
 const initialScores=useMemo(()=>batch?Object.fromEntries(remote.data!.students.map(student=>[
  student.id,Object.fromEntries(batch.columns.map(column=>[column.id,batch.scores[student.id]?.[column.id]??null]))
 ])): {},[batch,remote.data?.students]);
 useEffect(()=>{
  if(!batch){setBatchId('');setScores({});setSavedScores('');setHeaderDraft({});return;}
  setBatchId(batch.id);
  setScores(initialScores);
  setSavedScores(JSON.stringify(initialScores));
  setHeaderDraft(Object.fromEntries(batch.columns.map(column=>[column.id,{label:column.label,maxPoints:column.maxPoints,partNumber:column.partNumber}])));
  setResolveColumn('');
 },[batch?.id,batch?.revision,initialScores]);

 const dirty=Boolean(batch)&&JSON.stringify(scores)!==savedScores;
 const matrixParts=batch?[...new Set(batch.columns.map(column=>column.partNumber).filter((part):part is number=>part!==null))].sort((a,b)=>a-b):[];
 const hasHeaderChanges=batch?batch.columns.some(column=>{
  const draft=headerDraft[column.id];
  return !column.activityId&&draft&&(draft.label!==column.label||draft.maxPoints!==column.maxPoints||draft.partNumber!==column.partNumber);
 }):false;

 useEffect(()=>{if(!dirty)return;const warn=(event:BeforeUnloadEvent)=>event.preventDefault();window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[dirty]);

 function updateScore(studentId:string,columnId:string,value:string){
  const score=value===''?null:Number(value);
  setScores(current=>({...current,[studentId]:{...current[studentId],[columnId]:score}}));
  setMessage('');
 }

 async function createBatch(event:FormEvent){
  event.preventDefault();
  if(!remote.data)return;
  setBusy(true);setError('');setMessage('');
  try{
   const created=await apiPost<QuickData>('quick-grade-create',{courseId:course.id,period,title,columns:newColumns});
   setTitle('');setCreateOpen(false);setBatchId(created.batches[0]?.id??'');remote.reload();
  }catch(cause){setError(errorText(cause));}
  finally{setBusy(false);}
 }

 function openAddColumn(){
  const part=batch?.columns.find(column=>column.partNumber!==null)?.partNumber??null;
  setAddColumnDraft({label:'',maxPoints:5,partNumber:part});
  setAddColumnOpen(true);
 }

 async function addColumn(event:FormEvent){
  event.preventDefault();
  if(!batch)return;
  setBusy(true);setError('');setMessage('');
  try{
   await apiPost<{columnId:string;revision:number}>('quick-grade-add-column',{
    batchId:batch.id,revision:batch.revision,label:addColumnDraft.label,maxPoints:addColumnDraft.maxPoints,partNumber:addColumnDraft.partNumber
   });
   setAddColumnOpen(false);setMessage('Renglón añadido a la matriz.');remote.reload();
  }catch(cause){setError(errorText(cause));}
  finally{setBusy(false);}
 }

 async function save(){
  if(!batch||!remote.data)return;
  setBusy(true);setError('');setMessage('');
  try{
   await apiPost<{revision:number}>('quick-grade-save',{
    batchId:batch.id,revision:batch.revision,
    rows:remote.data.students.map(student=>({studentId:student.id,scores:Object.fromEntries(
     batch.columns.filter(column=>!column.activityId).map(column=>[column.id,scores[student.id]?.[column.id]??null])
    )}))
   });
   setSavedScores(JSON.stringify(scores));
   setMessage(batch.columns.some(column=>column.partNumber!==null)
    ?'Notas guardadas. Cada parte reúne sus renglones y aporta como máximo 25 puntos al libro oficial.'
    :'Notas guardadas. Puedes asignar cada renglón a una parte del período o clasificarlo como actividad cuando confirmes qué evaluaste.');
   remote.reload();
  }catch(cause){setError(errorText(cause));}
  finally{setBusy(false);}
 }

 async function saveHeaders(){
  if(!batch)return;
  setBusy(true);setError('');setMessage('');
  try{
   let revision=batch.revision;
   for(const column of batch.columns){
    if(column.activityId)continue;
    const draft=headerDraft[column.id];
    if(!draft||draft.label===column.label&&draft.maxPoints===column.maxPoints&&draft.partNumber===column.partNumber)continue;
    const result=await apiPost<{revision:number}>('quick-grade-edit-column',{
     batchId:batch.id,revision,columnId:column.id,label:draft.label,maxPoints:draft.maxPoints,partNumber:draft.partNumber
    });
    revision=result.revision;
   }
   setMessage('Renglones, máximos y partes actualizados.');remote.reload();
  }catch(cause){setError(errorText(cause));}
  finally{setBusy(false);}
 }

 function openResolver(column:QuickColumn){
  setResolveColumn(column.id);setResolveTitle(column.label);
  setResolveCategory(column.label.toLocaleLowerCase().includes('libreta')?'notebook':column.label.toLocaleLowerCase().includes('particip')?'participation':column.label.toLocaleLowerCase().includes('tarea')?'homework':'exam');
  const today=new Date().toISOString().slice(0,10),start=remote.data?.periodDates.start??today,end=remote.data?.periodDates.end??today;
  setResolveDate(today<start?start:today>end?end:today);setUseExisting(false);setResolveActivityId('');
 }

 async function resolve(event:FormEvent){
  event.preventDefault();
  if(!batch||!resolveColumn||dirty){setError('Guarda primero las notas antes de configurar esta columna.');return;}
  setBusy(true);setError('');setMessage('');
  try{
   const column=batch.columns.find(item=>item.id===resolveColumn)!;
   const body=useExisting
    ?{batchId:batch.id,revision:batch.revision,columnId:column.id,activityId:resolveActivityId}
    :{batchId:batch.id,revision:batch.revision,columnId:column.id,title:resolveTitle,category:resolveCategory,date:resolveDate};
   const result=await apiPost<{title:string;category:string;savedRows:number}>('quick-grade-assign',body);
   setMessage(`“${result.title}” quedó vinculado a ${categoryNames[result.category]??result.category} para ${result.savedRows} estudiantes. El puntaje de la parte no se cuenta dos veces.`);
   setResolveColumn('');remote.reload();
  }catch(cause){setError(errorText(cause));}
  finally{setBusy(false);}
 }

 async function linkParts(){
  if(!batch||dirty)return;
  setBusy(true);setError('');setMessage('');
  try{
   const result=await apiPost<{linked:number[]}>('quick-grade-link-parts',{batchId:batch.id,revision:batch.revision});
   setMessage(`Las partes ${result.linked.join(' y ')} de ${course.code} · ${period} ya aparecen en el libro oficial. Cada nota vacía permanece pendiente.`);
   remote.reload();
  }catch(cause){setError(errorText(cause));}
  finally{setBusy(false);}
 }

 function paste(event:ClipboardEvent<HTMLInputElement>,row:number,col:number){
  const text=event.clipboardData.getData('text/plain');
  if(!text.includes('\t')&&!text.includes('\n'))return;
  event.preventDefault();
  if(!batch||!remote.data)return;
  const columns=batch.columns.filter(item=>!item.activityId);
  const startColumn=columns.findIndex(item=>item.id===batch.columns[col]?.id);
  const result=parsePeriodScorePaste(text,row,startColumn,remote.data.students.map(item=>({id:item.id})),columns);
  if(result.error){setError(result.error);return;}
  setError('');setMessage(`Se pegaron ${result.updates.length} celdas. Guarda la matriz para confirmarlas.`);
  setScores(current=>{const next={...current};for(const update of result.updates)next[update.studentId]={...next[update.studentId],[update.columnId]:update.score};return next;});
 }

 const labels=remote.data?.categories??[];
 return <section className="quick-grade-matrix" aria-labelledby="quick-matrix-title">
  <div className="section-heading">
   <div><p className="eyebrow">CAPTURA RÁPIDA · SIN PROGRAMAR ACTIVIDAD</p><h2 id="quick-matrix-title">Matriz de calificaciones</h2>
    <p className="muted">Una columna por concepto, como en Excel. Agrupa varios renglones en la misma parte del período; sus puntos llegan juntos al libro.</p></div>
   <div className="toolbar"><label>Período<select aria-label="Período de matriz rápida" value={period} onChange={event=>{if(dirty&&!window.confirm('Hay notas sin guardar. ¿Cambiar de período y descartarlas?'))return;setPeriod(event.target.value);}}>{['P1','P2','P3','P4'].map(key=><option key={key} value={key}>{key} · {periodNames[key]}</option>)}</select></label><span className="pill">Curso {course.code}</span></div>
  </div>
  <div className="notice quick-grade-notice"><strong>Por parte:</strong> asigna a cada renglón la parte que le corresponde. El libro suma sus renglones y registra un máximo de 25 por parte. La asistencia y la disciplina diaria mantienen su registro habitual.</div>
  {error&&<div className="notice warning" role="alert">{error}</div>}{message&&<div className="notice success" role="status"><Check size={16}/>{message}</div>}
  {remote.loading&&!remote.data&&<div className="loading-state"><LoaderCircle className="spin"/> Cargando la matriz…</div>}
  {remote.error&&<div className="notice warning" role="alert">{remote.error}<button className="text-button" onClick={remote.reload}>Reintentar</button></div>}
  {remote.data&&<>
   <div className="toolbar quick-matrix-toolbar">
    <label>Captura guardada<select aria-label="Captura rápida guardada" value={batch?.id??''} disabled={dirty} onChange={event=>setBatchId(event.target.value)}><option value="">Elige una captura</option>{remote.data.batches.map(item=><option key={item.id} value={item.id}>{item.title||'Sin título'} · {item.columns.filter(column=>!column.activityId).length} renglones por identificar</option>)}</select></label>
    <button type="button" className="button primary" onClick={()=>setCreateOpen(value=>!value)}><Plus size={16}/>{createOpen?'Cerrar':'Nueva captura'}</button>
    {batch&&<span className="pill">{batch.columns.filter(column=>column.activityId).length} integradas · {batch.columns.filter(column=>!column.activityId).length} por configurar</span>}
   </div>
   {createOpen&&<form className="panel quick-matrix-create" onSubmit={createBatch}>
    <div className="section-heading"><div><h3>Define los renglones de esta captura</h3><p className="muted">Cada renglón puede ir a una de las cuatro partes de 25. Si todavía no eliges parte, el puntaje queda fuera del acumulado oficial.</p></div></div>
    <label>Nombre de la captura<input maxLength={160} placeholder={`${period} · Primera parte`} value={title} onChange={event=>setTitle(event.target.value)}/></label>
    <div className="table-wrap"><table className="data-table quick-matrix-setup"><thead><tr><th>Qué evalúas</th><th>Máximo</th><th>Parte</th><th></th></tr></thead><tbody>
     {newColumns.map((column,index)=><tr key={column.id??index}>
      <td><input aria-label={`Qué evalúa el renglón ${index+1}`} value={column.label} onChange={event=>setNewColumns(items=>items.map((item,i)=>i===index?{...item,label:event.target.value}:item))}/></td>
      <td><input aria-label={`Máximo del renglón ${index+1}`} type="number" min="0.01" max="10000" step="0.01" required value={column.maxPoints} onChange={event=>setNewColumns(items=>items.map((item,i)=>i===index?{...item,maxPoints:Number(event.target.value)}:item))}/></td>
      <td><select aria-label={`Parte del renglón ${index+1}`} value={column.partNumber??''} onChange={event=>setNewColumns(items=>items.map((item,i)=>i===index?{...item,partNumber:event.target.value?Number(event.target.value):null}:item))}><option value="">Sin asignar</option>{[1,2,3,4].map(part=><option key={part} value={part}>Parte {part} · /25</option>)}</select></td>
      <td><button className="button secondary" type="button" aria-label={`Quitar renglón ${index+1}`} disabled={newColumns.length<=1} onClick={()=>setNewColumns(items=>items.filter((_,i)=>i!==index))}><Trash2 size={15}/></button></td>
     </tr>)}
    </tbody></table></div>
    <div className="toolbar"><button type="button" className="button secondary" disabled={newColumns.length>=20} onClick={()=>setNewColumns(items=>[...items,{label:`Renglón ${items.length+1}`,maxPoints:5,partNumber:null}])}><Plus size={15}/> Añadir renglón</button><button className="button primary" disabled={busy||newColumns.some(item=>!item.label.trim()||item.maxPoints<=0)}><Save size={16}/> Abrir matriz</button></div>
   </form>}
   {batch?<>
    <div className="quick-matrix-titlebar"><div><span className="eyebrow">{period} · {course.code}</span><h3>{batch.title||'Captura sin título'}</h3></div><div className="quick-matrix-title-total"><strong>{fmt(batch.columns.reduce((sum,column)=>sum+column.maxPoints,0))}</strong><small>puntos brutos posibles</small></div></div>
    {batch.columns.some(column=>!column.activityId)&&<p className="muted quick-matrix-tip"><ClipboardPaste size={15}/> Puedes pegar un bloque desde Excel. Guarda las notas antes de configurar una columna como actividad.</p>}
    <div className="toolbar quick-matrix-toolbar"><button type="button" className="button secondary" disabled={busy||batch.columns.length>=20} onClick={openAddColumn}><Plus size={15}/> Añadir renglón a esta parte</button></div>
    {addColumnOpen&&<form className="panel quick-matrix-resolver" onSubmit={addColumn}><div className="quick-resolve-fields">
     <label>Qué evalúa este renglón<input required maxLength={160} value={addColumnDraft.label} onChange={event=>setAddColumnDraft(current=>({...current,label:event.target.value}))}/></label>
     <label>Máximo de puntos<input required type="number" min="0.01" max="10000" step="0.01" value={addColumnDraft.maxPoints} onChange={event=>setAddColumnDraft(current=>({...current,maxPoints:Number(event.target.value)}))}/></label>
     <label>Parte del período<select value={addColumnDraft.partNumber??''} onChange={event=>setAddColumnDraft(current=>({...current,partNumber:event.target.value?Number(event.target.value):null}))}><option value="">Sin asignar</option>{[1,2,3,4].map(part=><option key={part} value={part}>Parte {part} · /25</option>)}</select></label>
    </div><div className="toolbar"><button type="button" className="button secondary" onClick={()=>setAddColumnOpen(false)}>Cancelar</button><button className="button primary" disabled={busy||!addColumnDraft.label.trim()||addColumnDraft.maxPoints<=0}><Plus size={15}/> Añadir renglón</button></div></form>}
    {batch.columns.length===2&&batch.columns.every(column=>column.maxPoints===25&&!column.activityId)&&<div className="notice quick-grade-notice"><strong>Cuatro partes de 25:</strong> estas dos columnas pueden ocupar {remote.data.linkedPartCount===0?'las partes 1 y 2':'las partes 3 y 4'} del total oficial de este curso y período. Las categorías y actividades anteriores se conservan como respaldo y no se suman otra vez. {batch.columns.every(column=>column.partLinked)?<strong>Ya vinculadas al libro oficial.</strong>:remote.data.linkedPartCount>=4?<strong>Las cuatro partes ya están vinculadas.</strong>:<button type="button" className="button primary" disabled={busy||dirty} onClick={()=>void linkParts()}>Vincular estas dos partes al libro oficial</button>}</div>}
    <form onSubmit={event=>{event.preventDefault();void save();}}>
     <fieldset className="bare-fieldset" disabled={busy}>
      <div className="table-wrap quick-matrix-wrap"><table className="data-table quick-matrix-table"><thead><tr><th>N.º</th><th>Estudiante</th>
       {batch.columns.map((column,index)=>{const header=headerDraft[column.id]??{label:column.label,maxPoints:column.maxPoints,partNumber:column.partNumber};const hasScores=remote.data!.students.some(student=>scores[student.id]?.[column.id]!==null&&scores[student.id]?.[column.id]!==undefined);return <th key={column.id}><div className="quick-matrix-column-head">
        <input aria-label={`Qué evalúa el renglón ${index+1}`} disabled={Boolean(column.activityId)} value={header.label} onChange={event=>setHeaderDraft(current=>({...current,[column.id]:{...header,label:event.target.value}}))}/>
        <label>Máx.<input aria-label={`Máximo ${header.label}`} type="number" min="0.01" max="10000" step="0.01" disabled={Boolean(column.activityId)} value={header.maxPoints} onChange={event=>setHeaderDraft(current=>({...current,[column.id]:{...header,maxPoints:Number(event.target.value)}}))}/></label>
        <label>Parte<select aria-label={`Parte de ${header.label}`} disabled={Boolean(column.activityId)||hasScores} value={header.partNumber??''} onChange={event=>setHeaderDraft(current=>({...current,[column.id]:{...header,partNumber:event.target.value?Number(event.target.value):null}}))}><option value="">Sin asignar</option>{[1,2,3,4].map(part=><option key={part} value={part}>Parte {part} · /25</option>)}</select></label>
        {column.activityId?<small className="quick-column-assigned"><Check size={13}/> {column.title||'Integrada'} · {categoryNames[column.category??'']??column.category}</small>:<button type="button" className="text-button quick-column-classify" disabled={dirty||hasScores===false} onClick={()=>openResolver({...column,label:header.label,maxPoints:header.maxPoints,partNumber:header.partNumber})}><Tag size={13}/> Configurar evaluación</button>}
       </div></th>;})}
       {matrixParts.map(part=><th key={`part-${part}`}>Parte {part}<small>hasta 25 puntos</small></th>)}<th>Suma anotada</th>
      </tr></thead><tbody>{remote.data.students.map((student,rowIndex)=>{
       const partTotals=matrixParts.map(part=>{const columns=batch.columns.filter(column=>column.partNumber===part);const entered=columns.filter(column=>scores[student.id]?.[column.id]!==null&&scores[student.id]?.[column.id]!==undefined).length;const raw=columns.reduce((sum,column)=>sum+(scores[student.id]?.[column.id]??0),0);return {part,columns,entered,raw,points:Math.min(25,raw),complete:columns.length>0&&entered===columns.length};});
       const total=batch.columns.reduce((sum,column)=>sum+(scores[student.id]?.[column.id]??0),0);
       const completed=batch.columns.filter(column=>scores[student.id]?.[column.id]!==null&&scores[student.id]?.[column.id]!==undefined).length;
       return <tr key={student.id}><td>{String(student.number).padStart(2,'0')}</td><td className="student-name">{student.name}</td>
        {batch.columns.map((column,colIndex)=><td key={column.id}>{column.activityId?<span className="quick-matrix-readonly">{scores[student.id]?.[column.id]??'—'}</span>:<input className="score-input" type="number" aria-label={`${student.name} · ${column.label}`} min="0" max={headerDraft[column.id]?.maxPoints??column.maxPoints} step="0.01" placeholder="—" value={scores[student.id]?.[column.id]??''} onPaste={event=>paste(event,rowIndex,colIndex)} onChange={event=>updateScore(student.id,column.id,event.target.value)}/>}</td>)}
        {partTotals.map(part=><td className="quick-matrix-part-total" key={`part-total-${part.part}`}><strong className={part.complete?'':'pending-label'}>{part.complete?`${fmt(part.points)} / 25`:`Pendiente · ${fmt(part.points)} / 25`}</strong><small>{part.entered}/{part.columns.length} renglones{part.raw>25?' · máximo oficial aplicado':''}</small></td>)}
        <td><strong>{fmt(total)}</strong><small>{completed}/{batch.columns.length} notas</small></td>
       </tr>;
      })}</tbody></table></div>
      <div className="toolbar quick-matrix-save"><button type="submit" className="button primary" disabled={!dirty||busy}><Save size={16}/> Guardar notas</button><button type="button" className="button secondary" disabled={busy||dirty||!hasHeaderChanges} onClick={()=>void saveHeaders()}><Save size={15}/> Guardar renglones y partes</button><span className="muted">Los campos vacíos conservan estado pendiente.</span></div>
     </fieldset>
    </form>
    {resolveColumn&&<div className="panel quick-matrix-resolver"><div className="section-heading"><div><p className="eyebrow">CONFIGURACIÓN DEL RENGLÓN</p><h3>¿Qué evaluaste?</h3><p className="muted">Vincúlalo a una actividad ya preparada o crea una nota directa. Su puntaje permanece en la parte que seleccionaste y no se suma dos veces.</p></div><button type="button" className="button secondary" onClick={()=>setResolveColumn('')}>Cerrar</button></div>
     <form onSubmit={resolve}><label className="check-label"><input type="checkbox" checked={useExisting} onChange={event=>setUseExisting(event.target.checked)}/><span>Vincular a una actividad ya preparada</span></label>
      {useExisting?<label>Actividad<select required value={resolveActivityId} onChange={event=>setResolveActivityId(event.target.value)}><option value="">Selecciona la actividad</option>{remote.data.activities.map(item=><option key={item.id} value={item.id}>{item.title} · {categoryNames[item.category]??item.category} · máx. {fmt(item.maxPoints)}</option>)}</select></label>:<div className="quick-resolve-fields"><label>Qué actividad evaluaste<input required maxLength={250} value={resolveTitle} onChange={event=>setResolveTitle(event.target.value)}/></label><label>Categoría<select value={resolveCategory} onChange={event=>setResolveCategory(event.target.value as ActivityCategoryKey)}>{labels.map(item=><option key={item.key} value={item.key}>{item.label}</option>)}<option value="extra">Puntos extra</option></select></label><label>Fecha<input type="date" min={remote.data.periodDates.start} max={remote.data.periodDates.end} required value={resolveDate} onChange={event=>setResolveDate(event.target.value)}/></label></div>}
      <div className="toolbar"><button className="button primary" disabled={busy||!batch||dirty||useExisting&&!resolveActivityId}><Check size={16}/>{useExisting?'Vincular notas':'Crear actividad simple y vincular notas'}</button>{dirty&&<small className="muted">Guarda los cambios de la matriz antes de integrarla.</small>}</div>
     </form>
    </div>}
   </>:<div className="empty-state quick-matrix-empty"><h3>Empieza sin configurar actividades</h3><p>Abre una captura para {course.code}. Puedes anotar ahora y después decidir a qué actividad corresponde.</p><button type="button" className="button primary" onClick={()=>setCreateOpen(true)}><Plus size={16}/> Nueva captura rápida</button></div>}
  </>}
 </section>;
}
