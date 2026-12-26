SET LOCAL registro.migrating='yes';
CREATE TABLE IF NOT EXISTS workspaces (
 owner_id text PRIMARY KEY CHECK (length(owner_id) BETWEEN 1 AND 200),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS courses (
 id uuid PRIMARY KEY, owner_id text NOT NULL REFERENCES workspaces(owner_id),
 code text NOT NULL, name text NOT NULL,
 UNIQUE(owner_id,code), UNIQUE(id,owner_id)
);
CREATE TABLE IF NOT EXISTS teacher_timetables (
 owner_id text PRIMARY KEY REFERENCES workspaces(owner_id),
 revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
 entries jsonb NOT NULL DEFAULT '[]'::jsonb,
 block_times jsonb NOT NULL DEFAULT '[]'::jsonb,
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE teacher_timetables ADD COLUMN IF NOT EXISTS block_times jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE TABLE IF NOT EXISTS teacher_profiles (
 owner_id text PRIMARY KEY REFERENCES workspaces(owner_id),
 revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
 full_name text NOT NULL DEFAULT '',
 school_name text NOT NULL DEFAULT '',
 subject text NOT NULL DEFAULT '',
 education_level text NOT NULL DEFAULT '',
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS evaluation_plans (
 owner_id text NOT NULL REFERENCES workspaces(owner_id), period text NOT NULL,
 config jsonb NOT NULL, active boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 0,
 PRIMARY KEY(owner_id,period)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_active_plan ON evaluation_plans(owner_id) WHERE active=true;
CREATE TABLE IF NOT EXISTS curriculum_sequences (
 owner_id text PRIMARY KEY REFERENCES workspaces(owner_id),
 config jsonb NOT NULL,
 revision integer NOT NULL DEFAULT 0,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS students (
 id uuid PRIMARY KEY, owner_id text NOT NULL, course_id uuid NOT NULL,
 external_id text NOT NULL, number integer NOT NULL CHECK(number>0),
 name text NOT NULL CHECK(length(name)>0), active boolean NOT NULL DEFAULT true,
 UNIQUE(owner_id,course_id,external_id), UNIQUE(id,course_id,owner_id),
 FOREIGN KEY(course_id,owner_id) REFERENCES courses(id,owner_id)
);
CREATE TABLE IF NOT EXISTS class_sessions (
 id uuid PRIMARY KEY, owner_id text NOT NULL, course_id uuid NOT NULL,
 session_date date NOT NULL, block integer NOT NULL CHECK(block BETWEEN 1 AND 12),
 lesson_type text NOT NULL DEFAULT 'teoria' CHECK(lesson_type IN ('teoria','practica','ejercicios','repaso','correcciones','actividad_escolar','importada')),
 topic text NOT NULL DEFAULT '', notes text NOT NULL DEFAULT '',
 revision integer NOT NULL DEFAULT 0 CHECK(revision>=0), assessment_revision integer NOT NULL DEFAULT 0 CHECK(assessment_revision>=0), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,course_id,session_date,block), UNIQUE(id,course_id,owner_id),
 FOREIGN KEY(course_id,owner_id) REFERENCES courses(id,owner_id)
);
ALTER TABLE class_sessions ADD COLUMN IF NOT EXISTS assessment_revision integer NOT NULL DEFAULT 0 CHECK(assessment_revision>=0);
ALTER TABLE class_sessions DROP CONSTRAINT IF EXISTS class_sessions_lesson_type_check;
ALTER TABLE class_sessions ADD CONSTRAINT class_sessions_lesson_type_check CHECK(lesson_type IN ('teoria','practica','ejercicios','repaso','correcciones','actividad_escolar','importada'));
CREATE TABLE IF NOT EXISTS scheduled_sessions (
 owner_id text NOT NULL,
 course_id uuid NOT NULL,
 session_date date NOT NULL,
 block integer NOT NULL CHECK(block BETWEEN 1 AND 12),
 PRIMARY KEY(owner_id,course_id,session_date,block),
 FOREIGN KEY(course_id,owner_id) REFERENCES courses(id,owner_id)
);
CREATE TABLE IF NOT EXISTS attendance (
 owner_id text NOT NULL, course_id uuid NOT NULL, session_id uuid NOT NULL, student_id uuid NOT NULL,
 status text CHECK(status IS NULL OR status IN ('P','A','T','E','R')),
 behavior numeric CHECK(behavior IS NULL OR behavior BETWEEN 0 AND 10000),
 behavior_max numeric NOT NULL DEFAULT 10 CHECK(behavior_max>0),
 participation numeric CHECK(participation IS NULL OR participation BETWEEN 0 AND 10000),
 participation_max numeric NOT NULL DEFAULT 10 CHECK(participation_max>0),
 discipline numeric CHECK(discipline IS NULL OR discipline BETWEEN 0 AND 10000),
 discipline_max numeric NOT NULL DEFAULT 10 CHECK(discipline_max>0),
 daily_assessment_required boolean NOT NULL DEFAULT false,
 comment text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(session_id,student_id),
 CHECK(behavior IS NULL OR behavior<=behavior_max),
 FOREIGN KEY(session_id,course_id,owner_id) REFERENCES class_sessions(id,course_id,owner_id),
 FOREIGN KEY(student_id,course_id,owner_id) REFERENCES students(id,course_id,owner_id)
);
CREATE TABLE IF NOT EXISTS attendance_import_batches (
 id uuid PRIMARY KEY, owner_id text NOT NULL REFERENCES workspaces(owner_id),
 file_name text NOT NULL, summary jsonb NOT NULL, restoration jsonb NOT NULL,
 status text NOT NULL DEFAULT 'applied' CHECK(status IN ('applied','reverted')),
 created_at timestamptz NOT NULL DEFAULT now(), reverted_at timestamptz,
 UNIQUE(id,owner_id)
);
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS participation numeric;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS participation_max numeric NOT NULL DEFAULT 10 CHECK(participation_max>0);
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS discipline numeric;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS discipline_max numeric NOT NULL DEFAULT 10 CHECK(discipline_max>0);
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS daily_assessment_required boolean NOT NULL DEFAULT false;
ALTER TABLE attendance DROP CONSTRAINT IF EXISTS attendance_participation_range;
ALTER TABLE attendance ADD CONSTRAINT attendance_participation_range CHECK(participation IS NULL OR participation BETWEEN 0 AND participation_max);
ALTER TABLE attendance DROP CONSTRAINT IF EXISTS attendance_discipline_range;
ALTER TABLE attendance ADD CONSTRAINT attendance_discipline_range CHECK(discipline IS NULL OR discipline BETWEEN 0 AND discipline_max);
ALTER TABLE attendance DROP CONSTRAINT IF EXISTS attendance_status_check;
ALTER TABLE attendance ADD CONSTRAINT attendance_status_check CHECK(status IS NULL OR status IN ('P','A','T','E','R'));
CREATE TABLE IF NOT EXISTS activities (
 id uuid PRIMARY KEY, owner_id text NOT NULL, course_id uuid NOT NULL, shared_id uuid, period text NOT NULL DEFAULT 'P2',
 category text NOT NULL CHECK(category IN ('exam','participation','notebook','sequence','homework','extra')),
 title text NOT NULL CHECK(length(title)>0), activity_date date NOT NULL,
 block integer NOT NULL DEFAULT 1 CHECK(block BETWEEN 1 AND 12),
 max_points numeric NOT NULL CHECK(max_points>0 AND max_points<=10000),
 scoring_mode text NOT NULL DEFAULT 'points',
 rubric jsonb NOT NULL DEFAULT '[]'::jsonb, indicator_points jsonb NOT NULL DEFAULT '[]'::jsonb, description text NOT NULL DEFAULT '',
 sequence_code text NOT NULL DEFAULT '', sequence_activity_id text, sequence_planned_period text NOT NULL DEFAULT '', evidence text NOT NULL DEFAULT '',
 instrument text NOT NULL DEFAULT '', activity_purpose text NOT NULL DEFAULT '',
  competency text NOT NULL DEFAULT '', indicator text NOT NULL DEFAULT '', active_for_grading boolean NOT NULL DEFAULT true,
 revision integer NOT NULL DEFAULT 0 CHECK(revision>=0), created_at timestamptz DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(id,course_id,owner_id),
 FOREIGN KEY(course_id,owner_id) REFERENCES courses(id,owner_id),
 FOREIGN KEY(owner_id,period) REFERENCES evaluation_plans(owner_id,period)
);
ALTER TABLE activities DROP CONSTRAINT IF EXISTS activities_category_check;
ALTER TABLE activities ADD CONSTRAINT activities_category_check CHECK(category IN ('exam','participation','notebook','sequence','homework','extra'));
ALTER TABLE activities DROP CONSTRAINT IF EXISTS activities_scoring_mode_check;
ALTER TABLE activities ADD CONSTRAINT activities_scoring_mode_check CHECK(scoring_mode IN ('points','rubric','checklist','scale'));
ALTER TABLE activities ADD COLUMN IF NOT EXISTS shared_id uuid;
ALTER TABLE activities ADD COLUMN IF NOT EXISTS sequence_code text NOT NULL DEFAULT '';
ALTER TABLE activities ADD COLUMN IF NOT EXISTS sequence_activity_id text;
ALTER TABLE activities ADD COLUMN IF NOT EXISTS sequence_planned_period text NOT NULL DEFAULT '';
ALTER TABLE activities ADD COLUMN IF NOT EXISTS evidence text NOT NULL DEFAULT '';
ALTER TABLE activities ADD COLUMN IF NOT EXISTS instrument text NOT NULL DEFAULT '';
ALTER TABLE activities ADD COLUMN IF NOT EXISTS activity_purpose text NOT NULL DEFAULT '';
ALTER TABLE activities ADD COLUMN IF NOT EXISTS competency text NOT NULL DEFAULT '';
ALTER TABLE activities ADD COLUMN IF NOT EXISTS indicator text NOT NULL DEFAULT '';
ALTER TABLE activities ADD COLUMN IF NOT EXISTS indicator_points jsonb NOT NULL DEFAULT '[]'::jsonb;
 ALTER TABLE activities ADD COLUMN IF NOT EXISTS active_for_grading boolean NOT NULL DEFAULT true;
ALTER TABLE activities ADD COLUMN IF NOT EXISTS created_at timestamptz;
ALTER TABLE activities ALTER COLUMN created_at SET DEFAULT now();
CREATE TABLE IF NOT EXISTS evaluation_criteria (
 id uuid PRIMARY KEY, owner_id text NOT NULL REFERENCES workspaces(owner_id),
 label text NOT NULL CHECK(length(trim(label)) BETWEEN 1 AND 200),
 levels jsonb NOT NULL CHECK(jsonb_typeof(levels)='array'),
 active boolean NOT NULL DEFAULT true,
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,label), UNIQUE(id,owner_id)
);
CREATE TABLE IF NOT EXISTS grades (
 owner_id text NOT NULL, course_id uuid NOT NULL, activity_id uuid NOT NULL, student_id uuid NOT NULL,
 score numeric CHECK(score IS NULL OR score>=0), criterion_levels jsonb,
 comment text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(activity_id,student_id),
 FOREIGN KEY(activity_id,course_id,owner_id) REFERENCES activities(id,course_id,owner_id),
 FOREIGN KEY(student_id,course_id,owner_id) REFERENCES students(id,course_id,owner_id)
);
-- The rubric flow is persisted as connected records, not only JSON snapshots:
-- criterion catalog -> level values/descriptors -> activity assignment -> each student's selected level.
CREATE UNIQUE INDEX IF NOT EXISTS idx_activities_id_owner ON activities(id,owner_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_grades_activity_student_owner ON grades(activity_id,student_id,owner_id);
CREATE TABLE IF NOT EXISTS evaluation_criterion_values (
 owner_id text NOT NULL, criterion_id uuid NOT NULL,
 level_position integer NOT NULL CHECK(level_position BETWEEN 1 AND 6),
 level_label text NOT NULL CHECK(length(trim(level_label)) BETWEEN 1 AND 100),
 points numeric NOT NULL CHECK(points>=0), descriptor text NOT NULL DEFAULT '',
 PRIMARY KEY(criterion_id,level_position),
 FOREIGN KEY(criterion_id,owner_id) REFERENCES evaluation_criteria(id,owner_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS activity_criteria (
 owner_id text NOT NULL, activity_id uuid NOT NULL, criterion_key text NOT NULL,
 catalog_criterion_id uuid, criterion_label text NOT NULL,
 indicator_id text NOT NULL DEFAULT '', competency text NOT NULL DEFAULT '',
 weight numeric NOT NULL CHECK(weight>0), position integer NOT NULL CHECK(position>=1),
 levels_snapshot jsonb NOT NULL CHECK(jsonb_typeof(levels_snapshot)='array'),
 PRIMARY KEY(activity_id,criterion_key), UNIQUE(activity_id,position),
 UNIQUE(activity_id,criterion_key,owner_id),
 FOREIGN KEY(activity_id,owner_id) REFERENCES activities(id,owner_id) ON DELETE CASCADE,
 FOREIGN KEY(catalog_criterion_id,owner_id) REFERENCES evaluation_criteria(id,owner_id)
);
CREATE TABLE IF NOT EXISTS grade_criterion_ratings (
 owner_id text NOT NULL, activity_id uuid NOT NULL, student_id uuid NOT NULL, criterion_key text NOT NULL,
 level_position integer NOT NULL CHECK(level_position BETWEEN 0 AND 5),
 level_label text NOT NULL, points numeric NOT NULL CHECK(points>=0), descriptor text NOT NULL DEFAULT '',
 PRIMARY KEY(activity_id,student_id,criterion_key),
 FOREIGN KEY(activity_id,student_id,owner_id) REFERENCES grades(activity_id,student_id,owner_id) ON DELETE CASCADE,
 FOREIGN KEY(activity_id,criterion_key,owner_id) REFERENCES activity_criteria(activity_id,criterion_key,owner_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_criterion_values_owner ON evaluation_criterion_values(owner_id,criterion_id,level_position);
CREATE INDEX IF NOT EXISTS idx_activity_criteria_catalog ON activity_criteria(owner_id,catalog_criterion_id,activity_id);
CREATE INDEX IF NOT EXISTS idx_grade_criterion_ratings_activity ON grade_criterion_ratings(owner_id,activity_id,student_id);
-- One-time, idempotent normalization of records created by the previous JSON-only schema.
INSERT INTO evaluation_criterion_values(owner_id,criterion_id,level_position,level_label,points,descriptor)
SELECT c.owner_id,c.id,lv.position::integer,COALESCE(lv.value->>'label','Nivel '||lv.position::text),
       COALESCE(NULLIF(lv.value->>'points','')::numeric,0),COALESCE(lv.value->>'description','')
FROM evaluation_criteria c
CROSS JOIN LATERAL jsonb_array_elements(c.levels) WITH ORDINALITY AS lv(value,position)
ON CONFLICT(criterion_id,level_position) DO NOTHING;
INSERT INTO activity_criteria(owner_id,activity_id,criterion_key,catalog_criterion_id,criterion_label,indicator_id,competency,weight,position,levels_snapshot)
SELECT a.owner_id,a.id,r.value->>'id',c.id,COALESCE(r.value->>'label','Criterio'),
       COALESCE(r.value->>'indicatorId',''),COALESCE(r.value->>'competency',''),
       COALESCE(NULLIF(r.value->>'weight','')::numeric,1),r.position::integer,COALESCE(r.value->'levels','[]'::jsonb)
FROM activities a
CROSS JOIN LATERAL jsonb_array_elements(COALESCE(a.rubric,'[]'::jsonb)) WITH ORDINALITY AS r(value,position)
LEFT JOIN evaluation_criteria c ON c.owner_id=a.owner_id AND c.id::text=r.value->>'id'
WHERE COALESCE(r.value->>'id','')<>'' AND COALESCE(r.value->>'label','')<>''
ON CONFLICT(activity_id,criterion_key) DO NOTHING;
INSERT INTO grade_criterion_ratings(owner_id,activity_id,student_id,criterion_key,level_position,level_label,points,descriptor)
SELECT g.owner_id,g.activity_id,g.student_id,p.key,(p.value #>> '{}')::integer,
       COALESCE(level.value->>'label','Nivel'),COALESCE(NULLIF(level.value->>'points','')::numeric,0),COALESCE(level.value->>'description','')
FROM grades g
CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(g.criterion_levels)='object' THEN g.criterion_levels ELSE '{}'::jsonb END) AS p(key,value)
JOIN activity_criteria ac ON ac.owner_id=g.owner_id AND ac.activity_id=g.activity_id AND ac.criterion_key=p.key
CROSS JOIN LATERAL (SELECT ac.levels_snapshot->((p.value #>> '{}')::integer) AS value) AS level
WHERE jsonb_typeof(level.value)='object'
ON CONFLICT(activity_id,student_id,criterion_key) DO NOTHING;
CREATE TABLE IF NOT EXISTS save_operations (
 id uuid PRIMARY KEY, owner_id text NOT NULL REFERENCES workspaces(owner_id), request_id text NOT NULL,
 payload_hash text NOT NULL, receipt jsonb, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,request_id)
);
CREATE TABLE IF NOT EXISTS audit_entries (
 id uuid PRIMARY KEY, owner_id text NOT NULL REFERENCES workspaces(owner_id), operation text NOT NULL,
 entity_id text NOT NULL, before_data jsonb, after_data jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_students_course ON students(owner_id,course_id,number);
-- Plan de cada cuenta: gratuita (hasta 10 estudiantes) o pagada (sin límite).
CREATE TABLE IF NOT EXISTS account_plans (
 owner_id text PRIMARY KEY REFERENCES workspaces(owner_id),
 status text NOT NULL DEFAULT 'free' CHECK(status IN ('free','paid')),
 paid_until date,
 email text NOT NULL DEFAULT '',
 name text NOT NULL DEFAULT '',
 updated_at timestamptz NOT NULL DEFAULT now()
);
-- Las cuentas que ya existían antes de los planes conservan el acceso completo.
INSERT INTO account_plans(owner_id,status)
 SELECT owner_id,'paid' FROM workspaces WHERE created_at < '2026-12-16T16:44:43Z'
 ON CONFLICT (owner_id) DO NOTHING;
CREATE INDEX IF NOT EXISTS idx_session_course_date ON class_sessions(owner_id,course_id,session_date);
CREATE INDEX IF NOT EXISTS idx_scheduled_course_date ON scheduled_sessions(owner_id,course_id,session_date);
CREATE INDEX IF NOT EXISTS idx_activity_course_date ON activities(owner_id,course_id,activity_date);
CREATE INDEX IF NOT EXISTS idx_activity_shared ON activities(owner_id,shared_id) WHERE shared_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_notebook ON activities(owner_id,course_id,activity_date,block) WHERE category='notebook';
CREATE INDEX IF NOT EXISTS idx_audit_owner_date ON audit_entries(owner_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_evaluation_criteria_owner ON evaluation_criteria(owner_id,active,label);
-- Course-level instructional calendar. The teaching dates stay independent from
-- the evaluation period that receives the resulting grade.
CREATE TABLE IF NOT EXISTS course_sequence_plans (
 id uuid PRIMARY KEY,
 owner_id text NOT NULL,
 course_id uuid NOT NULL,
 sequence_activity_id text NOT NULL,
 start_date date NOT NULL,
 end_date date NOT NULL,
 assessment_period text,
 assessment_category text CHECK(assessment_category IS NULL OR assessment_category IN ('exam','sequence','homework','extra')),
 assessment_method text NOT NULL DEFAULT 'pending' CHECK(assessment_method IN ('pending','points','rubric')),
 assessment_format text NOT NULL DEFAULT '',
 activity_id uuid,
 revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
 active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(end_date>=start_date),
 FOREIGN KEY(course_id,owner_id) REFERENCES courses(id,owner_id),
 FOREIGN KEY(activity_id,course_id,owner_id) REFERENCES activities(id,course_id,owner_id),
 FOREIGN KEY(owner_id,assessment_period) REFERENCES evaluation_plans(owner_id,period)
);
ALTER TABLE course_sequence_plans ADD COLUMN IF NOT EXISTS assessment_category text CHECK(assessment_category IS NULL OR assessment_category IN ('exam','sequence','homework','extra'));
CREATE INDEX IF NOT EXISTS idx_course_sequence_plans_course_date ON course_sequence_plans(owner_id,course_id,start_date,end_date) WHERE active=true;
CREATE INDEX IF NOT EXISTS idx_course_sequence_plans_sequence ON course_sequence_plans(owner_id,sequence_activity_id,course_id) WHERE active=true;
CREATE TABLE IF NOT EXISTS period_score_plans (
 owner_id text NOT NULL, period text NOT NULL, revision integer NOT NULL DEFAULT 0,
 enabled boolean NOT NULL DEFAULT false, columns jsonb NOT NULL DEFAULT '[]'::jsonb,
 PRIMARY KEY(owner_id,period),
 FOREIGN KEY(owner_id) REFERENCES workspaces(owner_id)
);
CREATE TABLE IF NOT EXISTS period_scores (
 owner_id text NOT NULL, period text NOT NULL, course_id uuid NOT NULL, student_id uuid NOT NULL,
 column_id uuid NOT NULL, score numeric CHECK(score>=0 AND score<=100),
 PRIMARY KEY(owner_id,period,course_id,student_id,column_id),
 FOREIGN KEY(owner_id,period) REFERENCES period_score_plans(owner_id,period),
 FOREIGN KEY(student_id,course_id,owner_id) REFERENCES students(id,course_id,owner_id)
);
-- Quick grade sheets keep an unclassified score matrix separate until the teacher
-- identifies what was evaluated. Resolving a column copies its scores to grades.
CREATE TABLE IF NOT EXISTS quick_grade_batches (
 id uuid PRIMARY KEY, owner_id text NOT NULL, course_id uuid NOT NULL, period text NOT NULL,
 title text NOT NULL DEFAULT '', revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(id,owner_id),
 FOREIGN KEY(course_id,owner_id) REFERENCES courses(id,owner_id),
 FOREIGN KEY(owner_id,period) REFERENCES evaluation_plans(owner_id,period)
);
CREATE TABLE IF NOT EXISTS quick_grade_columns (
 id uuid PRIMARY KEY, owner_id text NOT NULL, batch_id uuid NOT NULL, label text NOT NULL,
 max_points numeric NOT NULL CHECK(max_points>0 AND max_points<=10000), position integer NOT NULL DEFAULT 1 CHECK(position>0),
 activity_id uuid, title text, category text,
 part_number integer CHECK(part_number IS NULL OR part_number BETWEEN 1 AND 4),
 UNIQUE(id,batch_id,owner_id),
 UNIQUE(batch_id,position),
 FOREIGN KEY(batch_id,owner_id) REFERENCES quick_grade_batches(id,owner_id) ON DELETE CASCADE,
 FOREIGN KEY(activity_id,owner_id) REFERENCES activities(id,owner_id),
 CHECK(category IS NULL OR category IN ('exam','participation','notebook','sequence','homework','extra'))
);
ALTER TABLE quick_grade_columns ADD COLUMN IF NOT EXISTS position integer NOT NULL DEFAULT 1;
ALTER TABLE quick_grade_columns ADD COLUMN IF NOT EXISTS part_number integer CHECK(part_number IS NULL OR part_number BETWEEN 1 AND 4);
CREATE TABLE IF NOT EXISTS quick_grade_scores (
 owner_id text NOT NULL, batch_id uuid NOT NULL, column_id uuid NOT NULL, course_id uuid NOT NULL, student_id uuid NOT NULL,
 score numeric CHECK(score IS NULL OR score>=0),
 PRIMARY KEY(column_id,student_id),
 FOREIGN KEY(column_id,batch_id,owner_id) REFERENCES quick_grade_columns(id,batch_id,owner_id) ON DELETE CASCADE,
 FOREIGN KEY(batch_id,owner_id) REFERENCES quick_grade_batches(id,owner_id) ON DELETE CASCADE,
 FOREIGN KEY(student_id,course_id,owner_id) REFERENCES students(id,course_id,owner_id)
);
CREATE INDEX IF NOT EXISTS idx_quick_grade_batches_course ON quick_grade_batches(owner_id,course_id,period,updated_at DESC);
-- A course may choose four direct 25-point parts as its official period total.
-- Source columns remain in the quick capture so later corrections are reflected
-- without copying or double counting their scores.
CREATE TABLE IF NOT EXISTS course_period_parts (
 owner_id text NOT NULL, course_id uuid NOT NULL, period text NOT NULL,
 part_number integer NOT NULL CHECK(part_number BETWEEN 1 AND 4),
 column_id uuid,
 PRIMARY KEY(owner_id,course_id,period,part_number),
 UNIQUE(owner_id,column_id),
 FOREIGN KEY(course_id,owner_id) REFERENCES courses(id,owner_id),
 FOREIGN KEY(column_id) REFERENCES quick_grade_columns(id)
);
-- Existing single-column links become the first component of that 25-point part.
UPDATE quick_grade_columns c SET part_number=p.part_number
FROM course_period_parts p
WHERE p.column_id=c.id AND p.owner_id=c.owner_id AND c.part_number IS NULL;
ALTER TABLE activities ADD COLUMN IF NOT EXISTS quick_capture boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS supervision_access (
 id uuid PRIMARY KEY,
 owner_id text NOT NULL REFERENCES workspaces(owner_id),
 owner_label text NOT NULL,
 email text NOT NULL,
 code_hash text UNIQUE,
 viewer_id text,
 invite_expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
 access_expires_at timestamptz,
 revoked_at timestamptz,
 CHECK(viewer_id IS NULL OR viewer_id <> owner_id),
 CHECK((viewer_id IS NULL) = (access_expires_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_supervision_owner ON supervision_access(owner_id);
CREATE INDEX IF NOT EXISTS idx_supervision_viewer ON supervision_access(viewer_id) WHERE revoked_at IS NULL;

-- An activity counts as configured only after its evaluation method was saved
-- (or it already holds grades). Including it in grades no longer implies it.
ALTER TABLE activities ADD COLUMN IF NOT EXISTS evaluation_configured boolean;
UPDATE activities a SET evaluation_configured=(
 EXISTS(SELECT 1 FROM audit_entries e WHERE e.owner_id=a.owner_id AND e.entity_id=a.id::text AND e.operation='activity.evaluation.configured')
 OR (NOT a.quick_capture AND EXISTS(SELECT 1 FROM grades g WHERE g.owner_id=a.owner_id AND g.activity_id=a.id AND g.score IS NOT NULL))
) WHERE a.evaluation_configured IS NULL;
ALTER TABLE activities ALTER COLUMN evaluation_configured SET DEFAULT false;
ALTER TABLE activities ALTER COLUMN evaluation_configured SET NOT NULL;

-- Evaluation profile per teacher and school year. Each save is a new version;
-- the highest version is the one in force.
CREATE TABLE IF NOT EXISTS specific_competencies (
 id uuid PRIMARY KEY,
 owner_id text NOT NULL,
 course_id uuid NOT NULL,
 position integer NOT NULL CHECK(position BETWEEN 1 AND 12),
 code text NOT NULL CHECK(length(code) BETWEEN 1 AND 20),
 label text NOT NULL CHECK(length(label) BETWEEN 1 AND 2000),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(id,course_id,owner_id),
 FOREIGN KEY(course_id,owner_id) REFERENCES courses(id,owner_id) ON DELETE CASCADE
);
ALTER TABLE activities ADD COLUMN IF NOT EXISTS specific_competency_id uuid;
ALTER TABLE activities DROP CONSTRAINT IF EXISTS activities_specific_competency_fk;
ALTER TABLE activities ADD CONSTRAINT activities_specific_competency_fk FOREIGN KEY(specific_competency_id,course_id,owner_id) REFERENCES specific_competencies(id,course_id,owner_id);
CREATE TABLE IF NOT EXISTS evaluation_profiles (
 id uuid PRIMARY KEY,
 owner_id text NOT NULL REFERENCES workspaces(owner_id),
 school_year text NOT NULL,
 version integer NOT NULL CHECK(version>0),
 config jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,school_year,version)
);
CREATE TABLE IF NOT EXISTS student_followups (
 id uuid PRIMARY KEY,
 owner_id text NOT NULL,
 course_id uuid NOT NULL,
 student_id uuid NOT NULL,
 period text NOT NULL DEFAULT 'P2',
 entry_date date NOT NULL,
 kind text NOT NULL CHECK(kind IN ('nota_docente','reunion_padres','acuerdo','plan_refuerzo','orientacion')),
 visibility text NOT NULL DEFAULT 'docente' CHECK(visibility IN ('docente','padres','direccion','todos')),
 title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 200),
 notes text NOT NULL DEFAULT '',
 resolved boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(student_id,course_id,owner_id) REFERENCES students(id,course_id,owner_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_student_followups_student ON student_followups(owner_id,course_id,student_id,entry_date DESC,created_at DESC);
-- Per-course MINERD level/cycle/modality & evaluation configuration, plus official center metadata.
ALTER TABLE courses ADD COLUMN IF NOT EXISTS education_level text;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS grade_level text NOT NULL DEFAULT '';
ALTER TABLE courses ADD COLUMN IF NOT EXISTS section text NOT NULL DEFAULT '';
ALTER TABLE courses ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT '';
ALTER TABLE courses ADD COLUMN IF NOT EXISTS shift text;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS evaluation_profile jsonb;
ALTER TABLE teacher_profiles ADD COLUMN IF NOT EXISTS regional text NOT NULL DEFAULT '';
ALTER TABLE teacher_profiles ADD COLUMN IF NOT EXISTS district text NOT NULL DEFAULT '';
ALTER TABLE teacher_profiles ADD COLUMN IF NOT EXISTS school_code text NOT NULL DEFAULT '';
ALTER TABLE teacher_profiles ADD COLUMN IF NOT EXISTS shift text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS student_recoveries (
 owner_id text NOT NULL,
 course_id uuid NOT NULL,
 student_id uuid NOT NULL,
 rp1 numeric CHECK(rp1 IS NULL OR (rp1 >= 0 AND rp1 <= 100)),
 rp2 numeric CHECK(rp2 IS NULL OR (rp2 >= 0 AND rp2 <= 100)),
 rp3 numeric CHECK(rp3 IS NULL OR (rp3 >= 0 AND rp3 <= 100)),
 rp4 numeric CHECK(rp4 IS NULL OR (rp4 >= 0 AND rp4 <= 100)),
 completivo_exam numeric CHECK(completivo_exam IS NULL OR (completivo_exam >= 0 AND completivo_exam <= 100)),
 extraordinario_exam numeric CHECK(extraordinario_exam IS NULL OR (extraordinario_exam >= 0 AND extraordinario_exam <= 100)),
 notes text NOT NULL DEFAULT '',
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,course_id,student_id),
 FOREIGN KEY(student_id,course_id,owner_id) REFERENCES students(id,course_id,owner_id) ON DELETE CASCADE
);
-- What the teacher decided about a final grade just below the minimum, with the exact grade it was
-- decided on: {choice, stage, exact, decidedAt}. No grade is raised without it.
ALTER TABLE student_recoveries ADD COLUMN IF NOT EXISTS final_decision jsonb;

ALTER TABLE activities ADD COLUMN IF NOT EXISTS schedule_log jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Comunicación con familias y biblioteca de recursos del docente.
CREATE TABLE IF NOT EXISTS family_messages (
 id uuid PRIMARY KEY,
 owner_id text NOT NULL,
 course_id uuid NOT NULL,
 student_id uuid,
 category text NOT NULL,
 subject text NOT NULL CHECK(length(trim(subject)) BETWEEN 1 AND 200),
 body text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'borrador' CHECK(status IN ('borrador','enviado')),
 channel text NOT NULL DEFAULT '',
 sent_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_family_messages_owner ON family_messages(owner_id, created_at DESC);
CREATE TABLE IF NOT EXISTS teaching_resources (
 id uuid PRIMARY KEY,
 owner_id text NOT NULL,
 course_id uuid,
 title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 200),
 url text NOT NULL CHECK(length(url) BETWEEN 1 AND 2000),
 kind text NOT NULL,
 folder text NOT NULL DEFAULT 'General',
 tags jsonb NOT NULL DEFAULT '[]'::jsonb,
 notes text NOT NULL DEFAULT '',
 favorite boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_teaching_resources_owner ON teaching_resources(owner_id, created_at DESC);
ALTER TABLE class_sessions ADD COLUMN IF NOT EXISTS skipped_dimensions text[] NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS daily_assessment_windows (
  owner_id text NOT NULL,
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  period text NOT NULL,
  date_from date,
  date_to date,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, course_id, period)
);

-- Ciclo de vida de cursos: archivado reversible y actas finales inmutables (.md) al cerrar período/año.
ALTER TABLE courses ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS archived_at timestamptz;
CREATE TABLE IF NOT EXISTS course_closing_archives (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES workspaces(owner_id) ON DELETE CASCADE,
  course_id uuid,
  course_code text NOT NULL,
  course_name text NOT NULL,
  period text NOT NULL,
  education_level text,
  student_count integer NOT NULL DEFAULT 0,
  markdown_content text NOT NULL,
  sha256 text NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_course_closing_archives_owner ON course_closing_archives(owner_id, closed_at DESC);

-- Legacy workspaces keep their identity. New years have a separate FK namespace.
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS school_year text NOT NULL DEFAULT '2026-2027';
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS teacher_owner text REFERENCES workspaces(owner_id);
CREATE UNIQUE INDEX IF NOT EXISTS teacher_year_unique ON workspaces(coalesce(teacher_owner,owner_id),school_year);
ALTER TABLE courses ADD COLUMN IF NOT EXISTS school_year text NOT NULL DEFAULT '2026-2027';
ALTER TABLE courses ADD COLUMN IF NOT EXISTS closed_periods text[] NOT NULL DEFAULT '{}';
ALTER TABLE courses ADD COLUMN IF NOT EXISTS lifecycle_revision bigint NOT NULL DEFAULT 0;
CREATE OR REPLACE FUNCTION assign_course_year() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 SELECT school_year INTO NEW.school_year FROM workspaces WHERE owner_id=NEW.owner_id;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS assign_course_year ON courses;
CREATE TRIGGER assign_course_year BEFORE INSERT ON courses FOR EACH ROW EXECUTE FUNCTION assign_course_year();

ALTER TABLE course_closing_archives ADD COLUMN IF NOT EXISTS school_year text NOT NULL DEFAULT '2026-2027';
ALTER TABLE course_closing_archives ADD COLUMN IF NOT EXISTS archive_type text NOT NULL DEFAULT 'legacy';
ALTER TABLE course_closing_archives ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
ALTER TABLE course_closing_archives ADD COLUMN IF NOT EXISTS source_revision bigint;
ALTER TABLE course_closing_archives ADD COLUMN IF NOT EXISTS summary_json jsonb;
ALTER TABLE course_closing_archives ADD COLUMN IF NOT EXISTS previous_archive_id uuid REFERENCES course_closing_archives(id);
ALTER TABLE course_closing_archives ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE course_closing_archives ADD COLUMN IF NOT EXISTS integrity_signature text;
-- Preserve independent historical custody if a teacher's workspace is removed.
ALTER TABLE course_closing_archives DROP CONSTRAINT IF EXISTS course_closing_archives_owner_id_fkey;
CREATE UNIQUE INDEX IF NOT EXISTS closing_version_unique ON course_closing_archives(owner_id,course_id,period,version) WHERE archive_type <> 'legacy';
-- Verifying a received document looks it up by its fingerprint, in any account.
CREATE INDEX IF NOT EXISTS closing_by_fingerprint ON course_closing_archives(sha256);
CREATE OR REPLACE FUNCTION keep_closing_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'ARCHIVE_IMMUTABLE' USING ERRCODE='P0001';
END $$;
DROP TRIGGER IF EXISTS prevent_archive_change ON course_closing_archives;
CREATE TRIGGER prevent_archive_change BEFORE UPDATE OR DELETE OR TRUNCATE ON course_closing_archives
 FOR EACH STATEMENT EXECUTE FUNCTION keep_closing_document();

CREATE INDEX IF NOT EXISTS attendance_by_course ON attendance(owner_id,course_id);
CREATE INDEX IF NOT EXISTS grades_by_course ON grades(owner_id,course_id);
CREATE INDEX IF NOT EXISTS quick_scores_by_course ON quick_grade_scores(owner_id,course_id);
CREATE INDEX IF NOT EXISTS family_by_course ON family_messages(owner_id,course_id);
CREATE INDEX IF NOT EXISTS resources_by_course ON teaching_resources(owner_id,course_id);

-- Guard every write path, including imports and writes originating from quick capture.
CREATE OR REPLACE FUNCTION guard_academic_record() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 r jsonb; old_r jsonb; cid uuid; own text; p text; dt date; frozen boolean; locks text[]; moving text;
BEGIN
 IF current_setting('registro.migrating',true)='yes' THEN RETURN NULL; END IF;
 IF TG_OP <> 'INSERT' THEN old_r := to_jsonb(OLD); END IF;
 IF TG_OP='DELETE' THEN r:=old_r; ELSE r:=to_jsonb(NEW); END IF;
 -- A handover moves one whole course to another account. Its records keep everything else as it was,
 -- except links to what stays with the teacher who leaves: shared copies and the criteria catalog.
 moving:=coalesce(current_setting('registro.handover',true),'');
 IF moving<>'' THEN
   IF coalesce(old_r->>'course_id',moving)=moving AND (
     (TG_OP='UPDATE' AND r-ARRAY['owner_id','shared_id','catalog_criterion_id']=old_r-ARRAY['owner_id','shared_id','catalog_criterion_id'])
     OR (TG_OP='UPDATE' AND TG_TABLE_NAME='teaching_resources' AND r->>'course_id' IS NULL AND r-'course_id'=old_r-'course_id')
     OR (TG_OP='DELETE' AND TG_TABLE_NAME='student_followups' AND old_r->>'visibility'='docente')
   ) THEN RETURN NULL; END IF;
   RAISE EXCEPTION 'COURSE_LOCKED';
 END IF;
 own:=r->>'owner_id'; cid:=(r->>'course_id')::uuid; p:=coalesce(r->>'period',r->>'assessment_period');
 IF TG_TABLE_NAME IN ('activity_criteria','grade_criterion_ratings','grades') THEN
   SELECT course_id,period INTO cid,p FROM activities WHERE owner_id=own AND id=(r->>'activity_id')::uuid;
 ELSIF TG_TABLE_NAME IN ('quick_grade_scores','quick_grade_columns') THEN
   SELECT course_id,period INTO cid,p FROM quick_grade_batches WHERE owner_id=own AND id=(r->>'batch_id')::uuid;
 ELSIF TG_TABLE_NAME='attendance' THEN
   SELECT session_date INTO dt FROM class_sessions WHERE owner_id=own AND id=(r->>'session_id')::uuid;
 ELSIF TG_TABLE_NAME IN ('class_sessions','scheduled_sessions') THEN
   dt:=(r->>'session_date')::date;
 END IF;
 IF TG_OP='UPDATE' AND old_r->>'owner_id' IS DISTINCT FROM own THEN RAISE EXCEPTION 'COURSE_LOCKED'; END IF;
 IF TG_OP='UPDATE' AND old_r->>'course_id' IS DISTINCT FROM r->>'course_id' THEN
   -- Notes and attendance never change course. A library resource or a message may, as long as
   -- the course it leaves is not protected; the one it joins is checked below like any other write.
   IF TG_TABLE_NAME NOT IN ('teaching_resources','family_messages') THEN RAISE EXCEPTION 'COURSE_LOCKED'; END IF;
   IF old_r->>'course_id' IS DISTINCT FROM current_setting('registro.purging',true)
      AND EXISTS(SELECT 1 FROM courses WHERE id=(old_r->>'course_id')::uuid AND owner_id=own
                 AND (archived OR 'ANUAL'=ANY(closed_periods)))
   THEN RAISE EXCEPTION 'COURSE_LOCKED'; END IF;
 END IF;
 IF cid IS NULL THEN RETURN NULL; END IF;
 IF current_setting('registro.purging',true)=cid::text THEN RETURN NULL; END IF;
 SELECT archived,closed_periods INTO frozen,locks FROM courses WHERE id=cid AND owner_id=own FOR SHARE;
 IF NOT FOUND OR frozen THEN RAISE EXCEPTION 'COURSE_LOCKED'; END IF;
 IF cardinality(locks)=0 THEN RETURN NULL; END IF;
 IF 'ANUAL'=ANY(locks) OR p=ANY(locks) OR coalesce(old_r->>'period',old_r->>'assessment_period')=ANY(locks) THEN
    RAISE EXCEPTION 'PERIOD_LOCKED';
 END IF;
 -- The dates that count are those the period was closed with; a received course may not share its
 -- new teacher's calendar.
 IF dt IS NOT NULL AND EXISTS(SELECT 1 FROM (
     SELECT coalesce(k.plan,e.config) AS config FROM evaluation_plans e
     LEFT JOIN course_closed_rules k ON k.owner_id=own AND k.course_id=cid AND k.period=e.period
     WHERE e.owner_id=own AND e.period=ANY(locks)) d
   WHERE dt BETWEEN (config->>'startDate')::date AND (config->>'endDate')::date
        OR (old_r->>'session_date')::date BETWEEN (config->>'startDate')::date AND (config->>'endDate')::date)
 THEN RAISE EXCEPTION 'PERIOD_LOCKED'; END IF;
 IF TG_TABLE_NAME='student_recoveries' THEN
   FOREACH p IN ARRAY locks LOOP
     IF (old_r->('r'||lower(p))) IS DISTINCT FROM (CASE WHEN TG_OP='DELETE' THEN NULL ELSE r->('r'||lower(p)) END)
       AND coalesce(old_r->>('r'||lower(p)),r->>('r'||lower(p))) IS NOT NULL THEN RAISE EXCEPTION 'PERIOD_LOCKED'; END IF;
   END LOOP;
 END IF;
 RETURN NULL;
END $$;
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['students','class_sessions','scheduled_sessions','attendance','activities','grades','activity_criteria','grade_criterion_ratings','quick_grade_batches','quick_grade_columns','quick_grade_scores','period_scores','course_period_parts','course_sequence_plans','specific_competencies','student_followups','student_recoveries','family_messages','teaching_resources','daily_assessment_windows']
 LOOP
   EXECUTE format('DROP TRIGGER IF EXISTS course_guard ON %I',t);
   EXECUTE format('CREATE TRIGGER course_guard AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION guard_academic_record()',t);
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION guard_course_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN
   IF current_setting('registro.purging',true) IS DISTINCT FROM OLD.id::text THEN RAISE EXCEPTION 'COURSE_LOCKED'; END IF;
   RETURN OLD;
 END IF;
 IF current_setting('registro.handover',true)=OLD.id::text THEN RETURN NEW; END IF;
 IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN RAISE EXCEPTION 'COURSE_LOCKED'; END IF;
 IF (OLD.archived OR 'ANUAL'=ANY(OLD.closed_periods)) AND
   (to_jsonb(NEW)-ARRAY['archived','archived_at','lifecycle_revision','closed_periods']) IS DISTINCT FROM
   (to_jsonb(OLD)-ARRAY['archived','archived_at','lifecycle_revision','closed_periods']) THEN
    RAISE EXCEPTION 'COURSE_LOCKED';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_course_identity ON courses;
CREATE TRIGGER guard_course_identity BEFORE UPDATE OR DELETE ON courses FOR EACH ROW EXECUTE FUNCTION guard_course_identity();

-- The date range is shared by all courses. Moving its boundaries must not
-- make attendance covered by an existing closure editable.
CREATE OR REPLACE FUNCTION guard_closed_dates() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('registro.migrating',true)='yes' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND (OLD.config->>'startDate',OLD.config->>'endDate',OLD.period)
    IS NOT DISTINCT FROM (NEW.config->>'startDate',NEW.config->>'endDate',NEW.period) THEN RETURN NEW; END IF;
 IF EXISTS (SELECT 1 FROM courses WHERE owner_id=OLD.owner_id AND OLD.period=ANY(closed_periods))
 THEN RAISE EXCEPTION 'PERIOD_LOCKED'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_closed_dates ON evaluation_plans;
CREATE TRIGGER guard_closed_dates BEFORE UPDATE OF config,period OR DELETE ON evaluation_plans FOR EACH ROW EXECUTE FUNCTION guard_closed_dates();

ALTER TABLE courses ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

-- Rules each course had when a period was closed. The plan, the direct sheet and the account scale
-- are shared by all of a teacher's courses; this copy keeps certified grades as they were.
CREATE TABLE IF NOT EXISTS course_closed_rules (
 owner_id text NOT NULL, course_id uuid NOT NULL,
 period text NOT NULL CHECK(period IN ('P1','P2','P3','P4','ANUAL')),
 plan jsonb, sheet jsonb, profile jsonb,
 frozen_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,course_id,period),
 FOREIGN KEY(course_id,owner_id) REFERENCES courses(id,owner_id) ON DELETE CASCADE
);
-- Periods closed before this table existed take the rules in force now. Once a course has rows,
-- later plans must not be added to it.
INSERT INTO course_closed_rules(owner_id,course_id,period,plan,sheet,profile)
SELECT c.owner_id,c.id,e.period,e.config,
 jsonb_build_object('period',e.period,'revision',COALESCE(s.revision,0),'enabled',COALESCE(s.enabled,false),'columns',COALESCE(s.columns,'[]'::jsonb)),
 c.evaluation_profile
FROM courses c JOIN evaluation_plans e ON e.owner_id=c.owner_id AND e.period IN ('P1','P2','P3','P4')
LEFT JOIN period_score_plans s ON s.owner_id=e.owner_id AND s.period=e.period
WHERE (e.period=ANY(c.closed_periods) OR 'ANUAL'=ANY(c.closed_periods))
 AND NOT EXISTS(SELECT 1 FROM course_closed_rules r WHERE r.owner_id=c.owner_id AND r.course_id=c.id AND r.period IN (e.period,'ANUAL'))
ON CONFLICT DO NOTHING;
INSERT INTO course_closed_rules(owner_id,course_id,period,profile)
SELECT owner_id,id,'ANUAL',evaluation_profile FROM courses WHERE 'ANUAL'=ANY(closed_periods)
ON CONFLICT DO NOTHING;
-- Rules that came with a received course: they apply to its open periods too, so grades recorded
-- by the previous teacher keep their value under the new account.
ALTER TABLE course_closed_rules ADD COLUMN IF NOT EXISTS inherited boolean NOT NULL DEFAULT false;

-- Handing a course over to another teacher. The code reaches the recipient outside the app; only
-- its fingerprint is kept, and it works only from the account with that email.
CREATE TABLE IF NOT EXISTS course_handovers (
 id uuid PRIMARY KEY,
 owner_id text NOT NULL REFERENCES workspaces(owner_id),
 course_id uuid NOT NULL,
 course_code text NOT NULL, course_name text NOT NULL, school_year text NOT NULL,
 from_label text NOT NULL,
 recipient_email text NOT NULL,
 reason text NOT NULL,
 archive_id uuid NOT NULL REFERENCES course_closing_archives(id),
 source_revision bigint NOT NULL,
 counts jsonb NOT NULL DEFAULT '{}'::jsonb,
 share_private boolean NOT NULL DEFAULT false,
 -- The private notes the outgoing teacher chose to keep: they leave the course, not the account.
 private_notes jsonb NOT NULL DEFAULT '[]'::jsonb,
 code_hash text UNIQUE,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 accepted_at timestamptz, recipient_owner text, recipient_archive_id uuid REFERENCES course_closing_archives(id),
 cancelled_at timestamptz,
 CHECK(accepted_at IS NULL OR cancelled_at IS NULL),
 CHECK((accepted_at IS NULL)=(recipient_owner IS NULL)),
 CHECK(recipient_owner IS NULL OR recipient_owner<>owner_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_handover ON course_handovers(course_id) WHERE accepted_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_handovers_owner ON course_handovers(owner_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_handovers_recipient ON course_handovers(recipient_owner) WHERE recipient_owner IS NOT NULL;
-- Every key that carries the owner is checked when the statement ends, as before, but a handover may
-- ask to check them all together once the whole course has moved.
DO $$
DECLARE k record;
BEGIN
 FOR k IN SELECT c.conrelid::regclass AS child,c.conname FROM pg_constraint c
   WHERE c.contype='f' AND NOT c.condeferrable AND c.connamespace='public'::regnamespace
     AND EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey) AND a.attname='owner_id')
     AND EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.conrelid AND a.attname IN ('course_id','activity_id','batch_id') AND NOT a.attisdropped)
 LOOP
   EXECUTE format('ALTER TABLE %s ALTER CONSTRAINT %I DEFERRABLE INITIALLY IMMEDIATE',k.child,k.conname);
 END LOOP;
END $$;

SET LOCAL registro.migrating='no';
