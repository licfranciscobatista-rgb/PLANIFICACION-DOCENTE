import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DBAdapter } from './db';
import { AppError, COMPETENCY_GROUPS, type ActivityCategoryKey, type CompetencyKey } from './model';
import { requireDate } from './engine';

const periodSchema=z.enum(['P1','P2','P3','P4']);
const categorySchema=z.enum(['exam','participation','notebook','sequence','homework','extra']);
const numberSchema=z.number().finite().min(0).max(10000);
const columnSchema=z.object({id:z.string().uuid().optional(),label:z.string().trim().min(1).max(160),maxPoints:numberSchema.refine(v=>v>0)});
const createSchema=z.object({courseId:z.string().uuid(),period:periodSchema,title:z.string().trim().max(160).default(''),columns:z.array(columnSchema).min(1).max(20)});
const scoresSchema=z.object({batchId:z.string().uuid(),revision:z.number().int().min(0),rows:z.array(z.object({studentId:z.string().uuid(),scores:z.record(z.string().uuid(),numberSchema.nullable())})).max(1000)});
const editColumnSchema=z.object({batchId:z.string().uuid(),revision:z.number().int().min(0),columnId:z.string().uuid(),label:z.string().trim().min(1).max(160),maxPoints:numberSchema.refine(v=>v>0)});
const resolveSchema=z.object({batchId:z.string().uuid(),revision:z.number().int().min(0),columnId:z.string().uuid(),activityId:z.string().uuid().optional(),title:z.string().trim().min(1).max(250).optional(),category:categorySchema.optional(),date:z.string().optional()});
const str=(v:unknown)=>v==null?'':String(v);
const num=(v:unknown)=>v==null?null:Number(v);
const json=<T>(v:unknown,fallback:T):T=>v==null?fallback:typeof v==='string'?JSON.parse(v) as T:v as T;
const fallbackCompetency:Record<ActivityCategoryKey,CompetencyKey>={exam:'logico_matematica',participation:'desarrollo_personal',notebook:'logico_matematica',sequence:'logico_matematica',homework:'logico_matematica',extra:'logico_matematica'};
function parsed<T>(schema:z.ZodType<T>,value:unknown):T{const result=schema.safeParse(value);if(!result.success)throw new AppError(400,result.error.issues[0]!.message);return result.data;}
async function log(db:DBAdapter,owner:string,operation:string,id:string,before:unknown,after:unknown){await db.query('INSERT INTO audit_entries(id,owner_id,operation,entity_id,before_data,after_data) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',[randomUUID(),owner,operation,id,JSON.stringify(before),JSON.stringify(after)]);}

export async function getQuickGradeSheet(db:DBAdapter,owner:string,courseId:string,period:string){
 if(!periodSchema.safeParse(period).success)throw new AppError(400,'Selecciona un período válido.');
 const course=(await db.query('SELECT id,code,name FROM courses WHERE owner_id=$1 AND id=$2',[owner,courseId])).rows[0];
 if(!course)throw new AppError(404,'El curso no pertenece a este registro.');
 const planRow=(await db.query('SELECT config FROM evaluation_plans WHERE owner_id=$1 AND period=$2',[owner,period])).rows[0];
 if(!planRow)throw new AppError(404,`Configura ${period} antes de guardar calificaciones.`);
 const plan=json<{startDate:string;endDate:string;categories:{key:string;label:string;competency:CompetencyKey|null}[]}>(planRow.config,{startDate:'',endDate:'',categories:[]});
 const students=(await db.query('SELECT id,number,name FROM students WHERE owner_id=$1 AND course_id=$2 AND active=true ORDER BY number,id',[owner,courseId])).rows.map(row=>({id:str(row.id),number:Number(row.number),name:str(row.name)}));
 const activityRows=(await db.query("SELECT id,title,category,max_points,scoring_mode,active_for_grading FROM activities WHERE owner_id=$1 AND course_id=$2 AND period=$3 AND active_for_grading=true AND scoring_mode='points' ORDER BY activity_date,title,id",[owner,courseId,period])).rows;
 const batchRows=(await db.query('SELECT id,title,revision,created_at::text AS created_at,updated_at::text AS updated_at FROM quick_grade_batches WHERE owner_id=$1 AND course_id=$2 AND period=$3 ORDER BY updated_at DESC,id',[owner,courseId,period])).rows;
 const linkedColumns=(await db.query('SELECT column_id FROM course_period_parts WHERE owner_id=$1 AND course_id=$2 AND period=$3 AND column_id IS NOT NULL',[owner,courseId,period])).rows;
 const linkedIds=new Set(linkedColumns.map(row=>str(row.column_id)));
 const batches=[];
 for(const batch of batchRows){
  const columns=(await db.query('SELECT id,label,max_points,activity_id,title,category FROM quick_grade_columns WHERE owner_id=$1 AND batch_id=$2 ORDER BY position,id',[owner,batch.id])).rows;
  const scores=(await db.query('SELECT column_id,student_id,score FROM quick_grade_scores WHERE owner_id=$1 AND batch_id=$2',[owner,batch.id])).rows;
  const scoreMap:Record<string,Record<string,number|null>>={};for(const row of scores)(scoreMap[str(row.student_id)]??={})[str(row.column_id)]=num(row.score);
  batches.push({id:str(batch.id),title:str(batch.title),revision:Number(batch.revision),createdAt:str(batch.created_at),updatedAt:str(batch.updated_at),columns:columns.map(column=>({id:str(column.id),label:str(column.label),maxPoints:Number(column.max_points),activityId:str(column.activity_id)||null,title:str(column.title)||null,category:str(column.category)||null,partLinked:linkedIds.has(str(column.id))})),scores:scoreMap});
 }
 return {course:{id:str(course.id),code:str(course.code),name:str(course.name)},period,periodDates:{start:plan.startDate,end:plan.endDate},categories:plan.categories.map(item=>({key:item.key,label:item.label})),students,activities:activityRows.map(row=>({id:str(row.id),title:str(row.title),category:str(row.category),maxPoints:Number(row.max_points)})),linkedPartCount:linkedColumns.length,batches};
}

export async function createQuickGradeBatch(db:DBAdapter,owner:string,input:unknown){
 const value=parsed(createSchema,input);if(value.columns.reduce((sum,column)=>sum+column.maxPoints,0)>1000)throw new AppError(400,'La matriz no puede superar 1,000 puntos posibles.');
 return db.transaction(async tx=>{
  const course=(await tx.query('SELECT id FROM courses WHERE owner_id=$1 AND id=$2',[owner,value.courseId])).rows[0];if(!course)throw new AppError(404,'El curso no pertenece a este registro.');
  if(!(await tx.query('SELECT period FROM evaluation_plans WHERE owner_id=$1 AND period=$2',[owner,value.period])).rows.length)throw new AppError(404,`Configura ${value.period} antes de guardar calificaciones.`);
  const roster=(await tx.query('SELECT id FROM students WHERE owner_id=$1 AND course_id=$2 AND active=true',[owner,value.courseId])).rows;if(!roster.length)throw new AppError(400,'Añade estudiantes al curso antes de capturar notas.');
  const id=randomUUID();await tx.query('INSERT INTO quick_grade_batches(id,owner_id,course_id,period,title) VALUES($1,$2,$3,$4,$5)',[id,owner,value.courseId,value.period,value.title]);
  const columns=[];for(const [index,column] of value.columns.entries()){const columnId=column.id??randomUUID();await tx.query('INSERT INTO quick_grade_columns(id,owner_id,batch_id,label,max_points,position) VALUES($1,$2,$3,$4,$5,$6)',[columnId,owner,id,column.label||`Columna ${index+1}`,column.maxPoints,index+1]);columns.push({id:columnId,label:column.label,maxPoints:column.maxPoints});}
  await log(tx,owner,'quick-grade.created',id,null,{courseId:value.courseId,period:value.period,title:value.title,columns});return getQuickGradeSheet(tx,owner,value.courseId,value.period);
 });
}

export async function saveQuickGradeScores(db:DBAdapter,owner:string,input:unknown){
 const value=parsed(scoresSchema,input);
 return db.transaction(async tx=>{
  const batch=(await tx.query('SELECT id,course_id,period,title,revision FROM quick_grade_batches WHERE owner_id=$1 AND id=$2 FOR UPDATE',[owner,value.batchId])).rows[0];if(!batch)throw new AppError(404,'No se encontró la matriz rápida.');
  if(Number(batch.revision)!==value.revision)throw new AppError(409,'La matriz cambió en otra sesión. Recarga para conservar la versión más reciente.');
  const cols=(await tx.query('SELECT id,max_points,activity_id FROM quick_grade_columns WHERE owner_id=$1 AND batch_id=$2',[owner,value.batchId])).rows;const colMap=new Map(cols.map(column=>[str(column.id),column]));
  const roster=(await tx.query('SELECT id FROM students WHERE owner_id=$1 AND course_id=$2 AND active=true',[owner,batch.course_id])).rows;const members=new Set(roster.map(row=>str(row.id)));if(value.rows.length!==members.size)throw new AppError(400,'La matriz debe incluir a todos los estudiantes activos del curso.');
  const seen=new Set<string>();for(const row of value.rows){if(!members.has(row.studentId)||seen.has(row.studentId))throw new AppError(400,'La matriz contiene estudiantes ajenos o repetidos.');seen.add(row.studentId);for(const [columnId,score] of Object.entries(row.scores)){const column=colMap.get(columnId);if(!column||column.activity_id)throw new AppError(400,'Una columna ya asignada no puede cambiarse desde la matriz rápida.');if(score!==null&&score>Number(column.max_points))throw new AppError(400,`Una nota supera el máximo de ${Number(column.max_points)} puntos.`);}}
  const before=(await tx.query('SELECT column_id,student_id,score FROM quick_grade_scores WHERE owner_id=$1 AND batch_id=$2',[owner,value.batchId])).rows;
  for(const row of value.rows)for(const column of cols){if(column.activity_id)continue;const score=row.scores[str(column.id)]??null;await tx.query('INSERT INTO quick_grade_scores(owner_id,batch_id,column_id,course_id,student_id,score) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(column_id,student_id) DO UPDATE SET score=EXCLUDED.score',[owner,value.batchId,column.id,batch.course_id,row.studentId,score]);}
  await tx.query('UPDATE quick_grade_batches SET revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=$2',[owner,value.batchId]);
  await log(tx,owner,'quick-grade.saved',value.batchId,before,value.rows);return {revision:Number(batch.revision)+1,savedRows:value.rows.length};
 });
}

export async function editQuickGradeColumn(db:DBAdapter,owner:string,input:unknown){
 const value=parsed(editColumnSchema,input);return db.transaction(async tx=>{
  const batch=(await tx.query('SELECT revision FROM quick_grade_batches WHERE owner_id=$1 AND id=$2 FOR UPDATE',[owner,value.batchId])).rows[0];if(!batch)throw new AppError(404,'No se encontró la matriz rápida.');if(Number(batch.revision)!==value.revision)throw new AppError(409,'La matriz cambió en otra sesión. Recárgala antes de editar.');
  const column=(await tx.query('SELECT id,max_points,activity_id FROM quick_grade_columns WHERE owner_id=$1 AND batch_id=$2 AND id=$3 FOR UPDATE',[owner,value.batchId,value.columnId])).rows[0];if(!column)throw new AppError(404,'No se encontró esa columna.');if(column.activity_id)throw new AppError(409,'Esta columna ya forma parte de una actividad y se conserva como historial.');
  if((await tx.query('SELECT 1 FROM course_period_parts WHERE owner_id=$1 AND column_id=$2',[owner,value.columnId])).rows.length)throw new AppError(409,'Esta columna está vinculada al libro oficial. Su máximo y nombre se conservan.');
  const max=(await tx.query('SELECT max(score) AS score FROM quick_grade_scores WHERE owner_id=$1 AND batch_id=$2 AND column_id=$3',[owner,value.batchId,value.columnId])).rows[0]?.score;if(max!=null&&Number(max)>value.maxPoints)throw new AppError(400,`El máximo no puede ser menor que la nota guardada (${Number(max)}).`);
  await tx.query('UPDATE quick_grade_columns SET label=$4,max_points=$5 WHERE owner_id=$1 AND batch_id=$2 AND id=$3',[owner,value.batchId,value.columnId,value.label,value.maxPoints]);await tx.query('UPDATE quick_grade_batches SET revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=$2',[owner,value.batchId]);return {revision:Number(batch.revision)+1};
 });
}

export async function resolveQuickGradeColumn(db:DBAdapter,owner:string,input:unknown){
 const value=parsed(resolveSchema,input);if(!value.activityId&&(!value.title||!value.category||!value.date))throw new AppError(400,'Indica qué evaluaste, su categoría y la fecha para integrarla al registro.');if(value.date)requireDate(value.date);
 return db.transaction(async tx=>{
  const batch=(await tx.query('SELECT id,course_id,period,title,revision FROM quick_grade_batches WHERE owner_id=$1 AND id=$2 FOR UPDATE',[owner,value.batchId])).rows[0];if(!batch)throw new AppError(404,'No se encontró la matriz rápida.');if(Number(batch.revision)!==value.revision)throw new AppError(409,'La matriz cambió en otra sesión. Recárgala antes de asignar.');
  const column=(await tx.query('SELECT id,label,max_points,activity_id FROM quick_grade_columns WHERE owner_id=$1 AND batch_id=$2 AND id=$3 FOR UPDATE',[owner,value.batchId,value.columnId])).rows[0];if(!column)throw new AppError(404,'No se encontró esa columna.');if(column.activity_id)throw new AppError(409,'Esta columna ya está integrada al registro.');
  if((await tx.query('SELECT 1 FROM course_period_parts WHERE owner_id=$1 AND column_id=$2',[owner,value.columnId])).rows.length)throw new AppError(409,'Esta columna ya determina una parte del libro oficial. No se puede sumar otra vez como actividad.');
  const saved=(await tx.query('SELECT student_id,score FROM quick_grade_scores WHERE owner_id=$1 AND batch_id=$2 AND column_id=$3',[owner,value.batchId,value.columnId])).rows;
  let activityId:string,title:string,category:ActivityCategoryKey,maxPoints=Number(column.max_points);
  if(value.activityId){
   const activity=(await tx.query("SELECT id,title,category,max_points,scoring_mode FROM activities WHERE owner_id=$1 AND course_id=$2 AND period=$3 AND id=$4 AND active_for_grading=true FOR UPDATE",[owner,batch.course_id,batch.period,value.activityId])).rows[0];if(!activity)throw new AppError(404,'La actividad seleccionada no pertenece a este curso y período.');if(str(activity.scoring_mode)!=='points')throw new AppError(400,'Esta captura directa solo se puede asignar a actividades de puntos directos; no modifica rúbricas.');if(Number(activity.max_points)!==maxPoints)throw new AppError(400,`El máximo de la columna (${maxPoints}) debe ser igual al máximo de la actividad (${Number(activity.max_points)}).`);
   const existing=(await tx.query('SELECT student_id,score FROM grades WHERE owner_id=$1 AND activity_id=$2 AND score IS NOT NULL',[owner,value.activityId])).rows;if(existing.length)throw new AppError(409,'La actividad ya tiene notas. Para evitar reemplazarlas, crea una actividad directa nueva o revisa la matriz manualmente.');activityId=str(activity.id);title=str(activity.title);category=str(activity.category) as ActivityCategoryKey;maxPoints=Number(activity.max_points);
  }else{
   const evaluation=(await tx.query('SELECT config FROM evaluation_plans WHERE owner_id=$1 AND period=$2',[owner,batch.period])).rows[0];if(!evaluation)throw new AppError(404,'No se encontró el plan del período.');const config=json<{startDate:string;endDate:string;categories:{key:string;competency:CompetencyKey|null}[]}>(evaluation.config,{startDate:'',endDate:'',categories:[]});const date=value.date!;if(date<config.startDate||date>config.endDate)throw new AppError(400,'La fecha debe quedar dentro del período seleccionado.');category=value.category! as ActivityCategoryKey;title=value.title!;const competency=config.categories.find(item=>item.key===category)?.competency??fallbackCompetency[category];if(!COMPETENCY_GROUPS.some(item=>item.key===competency))throw new AppError(400,'No se encontró una competencia válida para esta categoría.');
   activityId=randomUUID();await tx.query("INSERT INTO activities(id,owner_id,course_id,period,category,title,activity_date,block,max_points,scoring_mode,rubric,description,sequence_code,sequence_planned_period,evidence,instrument,activity_purpose,competency,indicator,active_for_grading,quick_capture) VALUES($1,$2,$3,$4,$5,$6,$7::date,1,$8,'points','[]'::jsonb,'','','','','Captura rápida','Evaluación directa clasificada después de la captura',$9,'',true,true)",[activityId,owner,batch.course_id,batch.period,category,title,date,maxPoints,competency]);
  }
  const roster=(await tx.query('SELECT id FROM students WHERE owner_id=$1 AND course_id=$2 AND active=true',[owner,batch.course_id])).rows;
  if(saved.some(item=>item.score!==null&&item.score!==undefined&&Number(item.score)>maxPoints))throw new AppError(400,'Una nota guardada supera el máximo de la actividad seleccionada.');
  const nonNullExisting=(await tx.query('SELECT 1 FROM grades WHERE owner_id=$1 AND activity_id=$2 AND score IS NOT NULL LIMIT 1',[owner,activityId])).rows.length;if(nonNullExisting)throw new AppError(409,'La actividad ya contiene notas guardadas. No se sobrescribieron.');
  for(const student of roster){const score=saved.find(item=>str(item.student_id)===str(student.id))?.score??null;await tx.query('INSERT INTO grades(owner_id,course_id,activity_id,student_id,score,criterion_levels,comment) VALUES($1,$2,$3,$4,$5,NULL,$6) ON CONFLICT(activity_id,student_id) DO UPDATE SET score=EXCLUDED.score,comment=EXCLUDED.comment',[owner,batch.course_id,activityId,student.id,score,'Captura rápida desde matriz.']);}
  await tx.query('UPDATE quick_grade_columns SET activity_id=$4,title=$5,category=$6 WHERE owner_id=$1 AND batch_id=$2 AND id=$3',[owner,value.batchId,value.columnId,activityId,title,category]);await tx.query('UPDATE quick_grade_batches SET revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=$2',[owner,value.batchId]);
  await log(tx,owner,'quick-grade.assigned',value.batchId,null,{columnId:value.columnId,activityId,title,category,students:roster.length});return {activityId,title,category,revision:Number(batch.revision)+1,savedRows:roster.length};
 });
}
