import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createAgentImages, imageLimit } from '../lib/agentImages';

async function fixture() {
  const bytes = await sharp({ create: { width: 3, height: 3, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
  return {
    agentId: 'k1',
    ownerId: 't1',
    operation: 'receipt',
    key: 'synthetic-request-001',
    bytes,
    mime: 'image/png',
    authorize: async () => {},
    disconnected: () => false,
  };
}
test('network failure, unexpected links or provider failures cannot claim success or trigger a second upload', async () => {
  const req = await fixture();
  for (const reply of [
    () => {
      throw Error('private');
    },
    () => new Response('private', { status: 500 }),
    () => Response.json({ success: true, data: { url: 'https://example.test/private' } }),
    () => Response.json({ success: false, data: { url: 'https://i.ibb.co/test/f.png' } }),
  ]) {
    let count = 0;
    const upload = createAgentImages('fixture', async () => {
      count++;
      return reply();
    });
    for (let i = 0; i < 2; i++) await assert.rejects(upload(req), { code: 'UPLOAD_UNCONFIRMED' });
    assert.equal(count, 1);
  }
});
test('wrong media, compressed malformed images, excessive size and client cancellation never leave the server', async () => {
  const req = await fixture();
  let sent = false;
  const upload = createAgentImages('fixture', async () => {
    sent = true;
    throw Error();
  });
  for (const edits of [
    { mime: 'image/jpeg' },
    { bytes: Buffer.alloc(imageLimit + 1) },
    { bytes: req.bytes.subarray(0, 30) },
    { disconnected: () => true },
  ])
    await assert.rejects(upload({ ...req, ...edits }));
  assert.equal(sent, false);
});
test('parallel uploads are serialized per key; new keys do not inherit existing hosted links', async () => {
  const req = await fixture();
  let count = 0;
  const upload = createAgentImages('fixture', async () =>
    Response.json({ success: true, data: { url: 'https://i.ibb.co/test/f' + ++count + '.png' } }),
  );
  const first = upload(req);
  await assert.rejects(upload(req), { code: 'UPLOAD_PENDING' });
  assert.equal((await first).replayed, false);
  assert.equal((await upload(req)).replayed, true);
  await assert.rejects(upload({ ...req, operation: 'lesson' }), { code: 'UPLOAD_CONFLICT' });
  assert.equal((await upload({ ...req, agentId: 'other' })).replayed, false);
  assert.equal(count, 2);
});
