import type { Pool } from 'pg';
import { getDefaultSqliteDb, runImmediateTransaction, type SqliteDb } from './sqlite-client';
import { ensurePostgresSchemaReady, getPostgresPool, isPostgresConfigured, withPostgresTx } from './postgres-client';
import { DomainError } from '@/lib/types/domain';
import { canonicalHash } from '@/lib/crypto/hash';

export interface StoredAudit<T> { id: string; organisationId: string; revision: number; document: T; }
export const AUDIT_SCHEMA = `
CREATE TABLE IF NOT EXISTS financial_audit_cases (
 id TEXT PRIMARY KEY,
 organisation_id TEXT NOT NULL REFERENCES organisations(id),
 workspace_scope TEXT NOT NULL CHECK(workspace_scope IN ('DEMO','SANDBOX')),
 revision INTEGER NOT NULL DEFAULT 0,
 document_json TEXT NOT NULL CHECK(json_valid(document_json)),
 document_hash TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_financial_audits_scope ON financial_audit_cases(organisation_id,workspace_scope);
`;
type Row = { id:string; organisation_id:string; revision:number; document_json:string; document_hash:string };
function decode<T>(row:Row|undefined):StoredAudit<T>{
 if(!row)throw new DomainError('AUDIT_NOT_FOUND',404,'Audit case not found.');
 const document=JSON.parse(row.document_json) as T;
 if(canonicalHash(document)!==row.document_hash)throw new DomainError('AUDIT_INTEGRITY_MISMATCH',409,'Stored audit evidence integrity check failed.');
 return {id:row.id,organisationId:row.organisation_id,revision:row.revision,document};
}
export class AuditStore {
 constructor(private sqlite?:SqliteDb,private pg?:Pool){ if(sqlite)sqlite.exec(AUDIT_SCHEMA); }
 async list<T>(org:string,scope:string):Promise<StoredAudit<T>[]>{
 const rows=this.sqlite?this.sqlite.prepare('SELECT * FROM financial_audit_cases WHERE organisation_id=? AND workspace_scope=? ORDER BY created_at DESC').all(org,scope) as Row[]:(await this.pg!.query<Row>('SELECT * FROM financial_audit_cases WHERE organisation_id=$1 AND workspace_scope=$2 ORDER BY created_at DESC',[org,scope])).rows;
 return rows.map(row=>decode<T>(row));
 }
 async get<T>(id:string,org:string,scope:string):Promise<StoredAudit<T>>{
 const row=this.sqlite?this.sqlite.prepare('SELECT * FROM financial_audit_cases WHERE id=? AND organisation_id=? AND workspace_scope=?').get(id,org,scope) as Row|undefined:(await this.pg!.query<Row>('SELECT * FROM financial_audit_cases WHERE id=$1 AND organisation_id=$2 AND workspace_scope=$3',[id,org,scope])).rows[0];return decode<T>(row);
 }
 async create<T>(id:string,org:string,scope:string,document:T):Promise<void>{const now=new Date().toISOString(),args=[id,org,scope,JSON.stringify(document),canonicalHash(document),now,now];
 if(this.sqlite){runImmediateTransaction(this.sqlite,db=>{db.prepare('INSERT INTO financial_audit_cases(id,organisation_id,workspace_scope,document_json,document_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(...args);});}
 else await this.pg!.query('INSERT INTO financial_audit_cases(id,organisation_id,workspace_scope,document_json,document_hash,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7)',args);
 }
 async mutate<T>(id:string,org:string,scope:string,revision:number,fn:(document:T)=>T):Promise<StoredAudit<T>>{
 const apply=(row:Row|undefined)=>{const current=decode<T>(row);if(current.revision!==revision)throw new DomainError('AUDIT_CONFLICT',409,'This audit changed. Refresh before applying your decision.');const document=fn(current.document);return {...current,document,revision:current.revision+1};};
 if(this.sqlite)return runImmediateTransaction(this.sqlite,db=>{const updated=apply(db.prepare('SELECT * FROM financial_audit_cases WHERE id=? AND organisation_id=? AND workspace_scope=?').get(id,org,scope) as Row|undefined);db.prepare('UPDATE financial_audit_cases SET document_json=?,document_hash=?,revision=?,updated_at=? WHERE id=?').run(JSON.stringify(updated.document),canonicalHash(updated.document),updated.revision,new Date().toISOString(),id);return updated;});
 return withPostgresTx(this.pg!,async client=>{const result=await client.query<Row>('SELECT * FROM financial_audit_cases WHERE id=$1 AND organisation_id=$2 AND workspace_scope=$3 FOR UPDATE',[id,org,scope]);const updated=apply(result.rows[0]);await client.query('UPDATE financial_audit_cases SET document_json=$1,document_hash=$2,revision=$3,updated_at=$4 WHERE id=$5',[JSON.stringify(updated.document),canonicalHash(updated.document),updated.revision,new Date().toISOString(),id]);return updated;});
 }
}
export async function getAuditStore(){if(isPostgresConfigured()){const pool=getPostgresPool();await ensurePostgresSchemaReady(pool);return new AuditStore(undefined,pool);}return new AuditStore(getDefaultSqliteDb());}
