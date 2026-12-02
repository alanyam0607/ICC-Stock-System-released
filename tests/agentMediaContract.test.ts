import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaPaths, progressBodySchema, progressResponseSchema } from '../lib/agentMediaSpec';
import { AGENT_COMMENT } from '../lib/agentGuide';

test('raw-image contract rejects implicit JSON or multipart and documents consent plus bounded best-effort replay', () => {
  for (const { post } of Object.values(mediaPaths)) {
    assert.deepEqual(Object.keys(post.requestBody.content).sort(), ['image/jpeg', 'image/png', 'image/webp']);
    assert.equal(post['x-max-body-bytes'], 5 * 1024 * 1024);
    assert.equal(post['x-max-image-pixels'], 25_000_000);
    assert.equal(post['x-replay-ttl-seconds'], 600);
    const parameters = post.parameters as any[];
    const key = parameters.find((parameter) => parameter.name === 'Idempotency-Key');
    assert.equal(key.required, true);
    assert.equal(key.schema.minLength, 16);
    assert.equal(key.schema.maxLength, 128);
    assert.ok(new RegExp(key.schema.pattern).test('same-file_1234567'));
    assert.ok(!new RegExp(key.schema.pattern).test('unsafe/key'));
    const consent = parameters.find((parameter) => parameter.name === 'X-Confirm-ImgBB');
    assert.equal(consent.required, true);
    assert.equal(consent.schema.const, 'public');
    assert.match(post.description, /No automatic retry/);
    assert.match(post.description, /per instance/);
    assert.match(post.description, /keep and reuse the URL/i);
  }
  const photo = mediaPaths['/course-sessions/{id}/photo-upload'].post.parameters as any[];
  assert.ok(
    photo.some((parameter) => parameter.name === 'tutorId' && parameter.in === 'query' && parameter.required),
  );
});

test('photo-only progress preserves null, explicit public consent and the existing structured-note boundary', () => {
  const schema = progressBodySchema;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ['tutorId', 'expectedProgressNote', 'progressNote']);
  assert.deepEqual(schema.properties.progressNote.type, ['string', 'null']);
  assert.equal(schema.properties.appendPhotos.minItems, 1);
  assert.equal(schema.properties.appendPhotos.maxItems, 8);
  assert.equal(schema.properties.confirmPublicSharing.const, true);
  assert.equal(schema.properties.sectionIndex.minimum, 0);
  assert.match(schema.properties.sectionIndex.description, /Required.*multi_session_v1/);
  assert.match(schema.properties.sectionIndex.description, /Not accepted for plain notes/);
  assert.deepEqual(schema.allOf[0], {
    if: { required: ['appendPhotos'] },
    then: { required: ['confirmPublicSharing'] },
  });
  assert.deepEqual(schema.allOf[1], {
    if: { properties: { progressNote: { type: 'null' } }, required: ['progressNote'] },
    then: { properties: { expectedProgressNote: { type: 'null' } } },
  });
  assert.equal(progressResponseSchema.properties.confirmed.const, true);
  assert.equal(progressResponseSchema.properties.photoCount.minimum, 0);
});

test('shared profile guidance covers public consent, redaction and the separate durable business submission', () => {
  for (const term of [
    'ImgBB',
    '公開課程連結',
    '遮蓋',
    'EXIF',
    '5 MiB',
    '2500 萬',
    '16–128',
    'X-Confirm-ImgBB: public',
    '10 分鐘',
    'best-effort',
    'submitted:false',
    'receiptUrl',
    'appendPhotos',
    'confirmPublicSharing:true',
    'sectionIndex',
    'progressNote:null',
    '唔會自動簽到',
  ]) {
    assert.ok(AGENT_COMMENT.includes(term), term);
  }
  assert.match(AGENT_COMMENT, /唔好自動重試/);
  assert.match(AGENT_COMMENT, /重用 url，唔好再次上傳/);
  assert.ok(
    !AGENT_COMMENT.includes('icc_agent_'),
    'The reusable prompt contains no credential example or actual token',
  );
});
