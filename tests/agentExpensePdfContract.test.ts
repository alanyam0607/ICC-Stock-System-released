import test from 'node:test';
import assert from 'node:assert/strict';
import {
  expensePdfDescriptorSchema,
  expensePdfPaths,
  expenseSubmissionSuccessResponses,
} from '../lib/agentExpensePdfSpec';
import { AGENT_COMMENT } from '../lib/agentGuide';

test('new submission and replay both hand off a protected PDF descriptor, never a public file URL', () => {
  for (const status of ['200', '201'] as const) {
    const schema = expenseSubmissionSuccessResponses[status].content['application/json'].schema;
    assert.ok(schema.required.includes('pdf'));
    assert.equal(schema.properties.confirmed.const, true);
    assert.equal(schema.properties.pdf, expensePdfDescriptorSchema);
    assert.equal(schema.properties.pdf.properties.method.const, 'GET');
    assert.equal(schema.properties.pdf.properties.contentType.const, 'application/pdf');
  }
  const path = new RegExp(expensePdfDescriptorSchema.properties.path.pattern);
  assert.ok(path.test('/me/expenses/AGENT-EXPENSE-fixture/pdf'));
  for (const invalid of [
    'https://untrusted.example/file.pdf',
    '//untrusted.example/file.pdf',
    '/api/portal/v1/data/expense_claims',
    '/me/expenses/../pdf',
    '/me/expenses/a/pdf?token=secret',
  ]) {
    assert.ok(!path.test(invalid));
  }
  assert.match(expensePdfDescriptorSchema.properties.path.description, /preserving its \/api\/agent\/v1 prefix/);
  assert.match(
    expensePdfDescriptorSchema.properties.fileName.description,
    /never as a shell expression or destination path/,
  );
  assert.match(expensePdfDescriptorSchema.properties.fileName.description, /實體單交收表/);
  assert.match(expensePdfDescriptorSchema.properties.fileName.description, /電子單會計憑證/);
});

test('PDF GET is binary, uncached and bound to the original submission key, with explicit missing-image handling', () => {
  const method = expensePdfPaths['/me/expenses/{id}/pdf'].get;
  assert.equal(method['x-required-scope'], 'expenses:write');
  assert.equal(method['x-personal-key-only'], true);
  assert.deepEqual(method.security, [{ AgentBearer: [] }]);
  assert.ok(!Object.hasOwn(method, 'requestBody'));
  const key = method.parameters.find((parameter) => parameter.name === 'Idempotency-Key')!;
  assert.equal(key.required, true);
  assert.equal(key.in, 'header');
  assert.match(key.description, /original claim-submission key/);
  assert.match(key.description, /Do not generate a new key/);
  assert.deepEqual(Object.keys(method.responses['200'].content), ['application/pdf']);
  assert.equal(method.responses['200'].content['application/pdf'].schema.format, 'binary');
  assert.equal(method.responses['200'].headers['Cache-Control'].schema.const, 'no-store');
  assert.deepEqual(method.responses['200'].headers['X-Receipt-Image'].schema.enum, ['embedded', 'unavailable']);
  assert.match(method.description, /same personal Bearer token/);
  assert.match(method.description, /current home branch must match/);
  assert.match(method.description, /retry GET only/);
  assert.match(method.description, /Only ImgBB receipt images are automatically embedded/);
  assert.match(method.description, /attach their original receipt copy separately/);
});

test('shared profile asks for immediate actual private PDF delivery and does not turn download failure into another submission', () => {
  for (const term of [
    'confirmed:true（包括 replayed:true）',
    'pdf.method=GET',
    '/api/agent/v1',
    '原報銷提交 Idempotency-Key',
    '實際 PDF 檔案私下交回同一位用戶',
    '唔好上傳公開圖床或只回文字連結',
    '只重試領取 PDF',
    '唔好再 POST 報銷',
    'X-Receipt-Image',
    'embedded',
    'unavailable',
    '另作私人附件',
    '列印 Portal 交收表',
    '唔好聲稱申請人已簽署',
    'shell 指令或當路徑',
  ]) {
    assert.ok(AGENT_COMMENT.includes(term), term);
  }
});
