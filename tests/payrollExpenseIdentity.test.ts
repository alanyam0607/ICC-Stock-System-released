import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { transformSync } from 'esbuild';
import { createPayrollTutorResolver, isPayrollIdentityReference } from '../lib/payrollIdentity';

// Execute the actual page matcher without importing its live database singleton.
const source = fs.readFileSync(new URL('../pages/PayrollAudit.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('PayrollAudit.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let declaration = '';
function visit(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'findUserForClaim') { assert.equal(declaration, ''); declaration = `const ${node.getText(ast)};`; }
  ts.forEachChild(node, visit);
}
visit(ast); assert.ok(declaration);
const sandbox: any = { createPayrollTutorResolver, isPayrollIdentityReference };
vm.createContext(sandbox);vm.runInContext(transformSync(`${declaration}\nglobalThis.match = findUserForClaim;`, { loader:'ts', target:'es2022' }).code, sandbox);
const match = (claim: any, users: any[]) => {
  sandbox.payrollTutorResolver = createPayrollTutorResolver(users);
  return sandbox.match(claim);
};
const a = { id:'user-A',username:'login-a',fullName:'同名導師',tutorId:'STAFF-A' };
const b = { id:'user-B',username:'login-b',fullName:'同名導師',tutorId:'STAFF-B' };

test('exact applicant ID wins over another earlier same-name account in either roster order', () => {
  for (const roster of [[a,b],[b,a]]) {
    assert.equal(match({applicant_id:'user-B',applicant_name:'同名導師'},roster)?.id,'user-B');
    assert.equal(match({applicant_id:'user-A',applicant_name:'同名導師'},roster)?.id,'user-A');
  }
  // The returned identity is used as one grouping key; a claim cannot fan out by shared name.
  const grouped = new Map<string,number>();
  for (const c of [{applicant_id:'user-B',applicant_name:'同名導師',amount:40}]) { const user=match(c,[a,b]); grouped.set(user.id,(grouped.get(user.id)??0)+c.amount); }
  assert.deepEqual([...grouped],[['user-B',40]]);
});

test('canonical IDs beat cross-field aliases and preserve case-distinct accounts', () => {
  const alias = {...a,username:'user-B'};
  assert.equal(match({applicant_id:'user-B',applicant_name:a.fullName},[alias,b])?.id,'user-B');
  const upper={id:'ABC',username:'upper',fullName:'Upper'},lower={id:'abc',username:'lower',fullName:'Lower'};
  assert.equal(match({applicant_id:'ABC',applicant_name:'Lower'},[lower,upper])?.id,'ABC');
  assert.equal(match({applicant_id:'abc',applicant_name:'Upper'},[upper,lower])?.id,'abc');
  assert.equal(match({applicant_id:'Abc',applicant_name:'Upper'},[upper,lower]),null);
});

test('unresolved or ambiguous applicant IDs never fall through to a weaker display name', () => {
  assert.equal(match({applicant_id:'deleted-historical-user',applicant_name:'同名導師'},[a,b]),null);
  const roster=[{...a,tutorId:'COMMON'}, {...b,username:'COMMON',fullName:'Unique B'}];
  assert.equal(match({applicant_id:'COMMON',applicant_name:'Unique B'},roster),null);
});

test('unique legacy aliases and absent-ID names remain supported but placeholders/shared names never match', () => {
  assert.equal(match({applicant_id:' STAFF-B ',applicant_name:'outdated'},[a,b])?.id,'user-B');
  const unique={...b,fullName:'Unique B'};
  assert.equal(match({applicant_name:'Unique B'},[a,unique])?.id,'user-B');
  assert.equal(match({applicantId:'user-B',applicantName:'outdated'},[a,b])?.id,'user-B');
  assert.equal(match({applicant_id:'/',applicant_name:'同名導師'},[a,b]),null);
  assert.equal(match({applicant_id:'/',applicant_name:'/'},[{...a,fullName:'/',tutorId:'/'}]),null);
  assert.equal(match(null,[a,b]),null);
});
