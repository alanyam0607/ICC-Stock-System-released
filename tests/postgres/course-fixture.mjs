import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
export const KEY = '11111111-1111-4111-8111-111111111111';
export const OWNER = 'master';
export const SCOPES = ['courses-manage:read', 'courses-manage:write'];
export const GRANTS = {
  branchIds: ['main'],
  userIds: [OWNER],
  scopeGrants: Object.fromEntries(SCOPES.map((scope) => [scope, { branchIds: ['*'], userIds: ['*'] }])),
};
export const SQL_PATH = 'docs/database/master-agent-courses.sql';
export const futureCourse = (id = 'course-1') => ({
  id,
  course_name: 'Fictional Course',
  start_date: '2099-01-01',
  end_date: '2099-12-31',
  recurrence: 'specific_dates',
  weekdays: [],
  start_time: '10:00',
  end_time: '11:00',
  base_duration: 1,
  meal_break_duration: 0,
  main_tutor_id: 'tutor',
  main_tutor_rate: 100,
  assistant_tutors: [],
  assistant_tutor_id: null,
});
export const futureSession = (id = 'session-1', courseId = 'course-1', date = '2099-01-02') => ({
  id,
  course_id: courseId,
  course_name: 'Fictional Course',
  session_date: date,
  start_time: '10:00',
  end_time: '11:00',
  base_duration: 1,
  meal_break_duration: 0,
  main_tutor_id: 'tutor',
  main_tutor_status: 'assigned',
  main_tutor_rate: 100,
  assistant_tutors: [],
  assistant_tutor_id: null,
  assistant_tutor_status: 'not_needed',
  is_public_pool: false,
  notes: '',
});
const common = `course_name varchar,start_time varchar,end_time varchar,base_duration numeric,meal_break_duration numeric,
 main_tutor_id varchar,main_tutor_rate numeric,main_tutor_hour_subsidy numeric,main_tutor_rate_subsidy numeric,main_tutor_extra_subsidy numeric,main_tutor_subsidy_reason text,main_tutor_rate_tiers jsonb,
 assistant_tutors jsonb,assistant_tutor_id varchar,assistant_tutor_rate numeric,assistant_tutor_hour_subsidy numeric,assistant_tutor_rate_subsidy numeric,assistant_tutor_extra_subsidy numeric,assistant_tutor_subsidy_reason text,assistant_tutor_rate_tiers jsonb`;
export async function createCourseFixture(sqlPath = SQL_PATH) {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
 GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
 CREATE TABLE public.users(id text PRIMARY KEY,username text,full_name text,role text,"branchId" text,password text);
 CREATE TABLE public.branches(id text PRIMARY KEY,name text,type text);
 CREATE TABLE public.agent_access_keys(id uuid PRIMARY KEY,owner_id text,grant_snapshot jsonb,scopes text[],revoked_at timestamptz,expires_at timestamptz,
 CONSTRAINT agent_access_keys_scopes_check CHECK(cardinality(scopes) BETWEEN 1 AND 25));
 CREATE TABLE public.agent_review_events(kind text NOT NULL,record_id text NOT NULL,version text NOT NULL,branch_id text NOT NULL,key_id uuid NOT NULL,owner_id text NOT NULL,action text NOT NULL,decision_hash text NOT NULL,previous_status text NOT NULL,result_status text NOT NULL,decided_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(kind,record_id,version));
 ALTER TABLE public.agent_review_events ENABLE ROW LEVEL SECURITY;
 CREATE TABLE public.school_courses(id varchar PRIMARY KEY,${common},start_date varchar,end_date varchar,recurrence varchar,weekdays jsonb,created_at varchar,created_by varchar);
 CREATE TABLE public.school_course_sessions(id varchar PRIMARY KEY,${common},course_id varchar,session_date varchar,main_tutor_status varchar,assistant_tutor_status varchar,is_public_pool boolean,notes text,
 is_checked_in boolean DEFAULT false,check_in_time text,check_in_tutor_id text,check_in_tutor_name text,progress_note text,progress_photos jsonb);
 CREATE TABLE public.tutor_shifts(id text PRIMARY KEY,tutor_id text,branch_id text,shift_date date,status text,available_start_time text,available_end_time text,approved_start_time text,approved_end_time text);
 GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO service_role;
 REVOKE UPDATE,DELETE ON public.agent_review_events FROM service_role;
 INSERT INTO public.branches VALUES ('main','總校','main'),('fortress-hill','炮台山','branch'),('other','Other Fixture','branch');
 INSERT INTO public.users VALUES ('master','boss','Master Fixture','master','main','never returned'),('tutor','teacher','Tutor Fixture','tutor','main','never returned'),
 ('assistant','assistant','Assistant Fixture','trainee','fortress-hill','never returned'),('local','local','Local Fixture','tutor','other','never returned'),
 ('departed','departed','Departed Fixture','resigned','main','never returned'),('terminal','station','Terminal Fixture','terminal','main','never returned');`);
  await db.exec(readFileSync(sqlPath, 'utf8'));
  await db.query("INSERT INTO public.agent_access_keys VALUES($1,$2,$3,$4,NULL,now()+interval '1 day')", [
    KEY,
    OWNER,
    JSON.stringify(GRANTS),
    SCOPES,
  ]);
  await db.exec('SET ROLE service_role');
  const call = async (mode, args = {}, key = KEY, owner = OWNER) =>
    (
      await db.query('SELECT public.agent_master_courses($1::uuid,$2::text,$3::text,$4::jsonb) AS result', [
        key,
        owner,
        mode,
        JSON.stringify(args),
      ])
    ).rows[0].result;
  const insert = async (table, row) => {
    if (!['school_courses', 'school_course_sessions', 'tutor_shifts'].includes(table))
      throw Error('fixture table denied');
    await db.query(`INSERT INTO public.${table} SELECT * FROM jsonb_populate_record(NULL::public.${table},$1)`, [
      JSON.stringify(row),
    ]);
  };
  return { db, call, insert, key: KEY, owner: OWNER, grants: GRANTS, scopes: SCOPES };
}
