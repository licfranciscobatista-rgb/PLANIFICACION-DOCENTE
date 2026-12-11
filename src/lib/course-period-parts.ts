import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DBAdapter } from './db';
import { AppError } from './model';

const linkSchema = z.object({ batchId: z.string().uuid(), revision: z.number().int().min(0) });
export type CoursePeriodPart = { number: number; label: string; maxPoints: 25; points: number | null };

export async function readCoursePeriodParts(db: DBAdapter, owner: string, courseId: string, period: string, studentId: string): Promise<CoursePeriodPart[] | null> {
 const rows = (await db.query('SELECT p.part_number,c.label,c.max_points,s.score FROM course_period_parts p LEFT JOIN quick_grade_columns c ON c.id=p.column_id AND c.owner_id=p.owner_id LEFT JOIN quick_grade_scores s ON s.column_id=p.column_id AND s.owner_id=p.owner_id AND s.course_id=p.course_id AND s.student_id=$4 WHERE p.owner_id=$1 AND p.course_id=$2 AND p.period=$3 ORDER BY p.part_number',[owner,courseId,period,studentId])).rows;
 if(!rows.length)return null;
 if(rows.length!==4)throw new Error('Configuración incompleta de partes del período.');
 return rows.map(row=>({number:Number(row.part_number),label:row.label==null?`${Number(row.part_number)}.ª parte`:String(row.label),maxPoints:25 as const,points:row.score==null?null:Number(row.score)}));
}

export async function linkQuickGradeParts(db: DBAdapter, owner: string, input: unknown) {
 const parsed=linkSchema.safeParse(input);
 if(!parsed.success)throw new AppError(400,'Selecciona una captura válida para vincular.');
 const {batchId,revision}=parsed.data;
 return db.transaction(async tx=>{
  const batch=(await tx.query('SELECT id,course_id,period,revision FROM quick_grade_batches WHERE owner_id=$1 AND id=$2 FOR UPDATE',[owner,batchId])).rows[0];
  if(!batch)throw new AppError(404,'No se encontró la captura de este docente.');
  if(Number(batch.revision)!==revision)throw new AppError(409,'La captura cambió. Recárgala antes de vincular.');
  const columns=(await tx.query('SELECT id,label,max_points,activity_id FROM quick_grade_columns WHERE owner_id=$1 AND batch_id=$2 ORDER BY position,id',[owner,batchId])).rows;
  if(columns.length!==2||columns.some(column=>Number(column.max_points)!==25||column.activity_id))throw new AppError(400,'Para vincularla como las primeras dos partes, la captura debe tener exactamente dos columnas sin clasificar, de 25 puntos cada una.');
  const current=(await tx.query('SELECT part_number,column_id FROM course_period_parts WHERE owner_id=$1 AND course_id=$2 AND period=$3 ORDER BY part_number FOR UPDATE',[owner,batch.course_id,batch.period])).rows;
  if(current.length&&current.length!==4)throw new AppError(409,'La configuración de partes está incompleta. No se cambiaron notas.');
  const nextParts=current.length?current.every((row,index)=>Number(row.part_number)===index+1)&&current[0]?.column_id&&current[1]?.column_id&&!current[2]?.column_id&&!current[3]?.column_id?[3,4]:null:[1,2];
  if(!nextParts)throw new AppError(409,'Este curso y período ya tienen sus partes vinculadas. No se reemplazaron notas.');
  const duplicate=(await tx.query('SELECT 1 FROM course_period_parts WHERE owner_id=$1 AND column_id=ANY($2::uuid[]) LIMIT 1',[owner,columns.map(column=>column.id)])).rows;
  if(duplicate.length)throw new AppError(409,'Una de estas columnas ya está vinculada al libro oficial.');
  const invalid=(await tx.query('SELECT 1 FROM quick_grade_scores WHERE owner_id=$1 AND batch_id=$2 AND score>25 LIMIT 1',[owner,batchId])).rows;
  if(invalid.length)throw new AppError(400,'Hay una nota superior a 25. Corrígela antes de vincular.');
  if(current.length){for(let index=0;index<2;index++)await tx.query('UPDATE course_period_parts SET column_id=$5 WHERE owner_id=$1 AND course_id=$2 AND period=$3 AND part_number=$4',[owner,batch.course_id,batch.period,nextParts[index],columns[index]!.id]);}
  else for(let part=1;part<=4;part++)await tx.query('INSERT INTO course_period_parts(owner_id,course_id,period,part_number,column_id) VALUES($1,$2,$3,$4,$5)',[owner,batch.course_id,batch.period,part,part<=2?columns[part-1]!.id:null]);
  await tx.query('INSERT INTO audit_entries(id,owner_id,operation,entity_id,before_data,after_data) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',[randomUUID(),owner,'course-period-parts.linked',String(batch.course_id),JSON.stringify(null),JSON.stringify({period:batch.period,batchId,columns:columns.map(column=>column.id)})]);
  return {courseId:String(batch.course_id),period:String(batch.period),parts:4,linked:nextParts};
 });
}
