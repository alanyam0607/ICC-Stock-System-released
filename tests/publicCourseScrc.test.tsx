import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fetchPublicCourseScrc, publicScrcStatus, validPublicScrcRef } from '../lib/publicCourseScrc';
import { PublicCourseScrcBadge, PublicCourseScrcDialog } from '../components/PublicCourseScrc';

const query = { courseId: 'course-1', sessionId: 'session-1', ref: 'a'.repeat(64) };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('status labels distinguish provided, not provided and unknown without claiming verification or linking a document', () => {
  for (const [provided, text] of [
    [true, '已提供'],
    [false, '未提供'],
    [undefined, '狀態未知'],
  ] as const) {
    const markup = renderToStaticMarkup(<PublicCourseScrcBadge provided={provided} tutorName="示範導師" />);
    assert.match(markup, new RegExp(`SCRC ${text}`));
    assert.doesNotMatch(markup, /已核實|已驗證|有效證明|<a |<img|<button/);
  }
  assert.equal(publicScrcStatus('false'), '狀態未知');
  const clickable = renderToStaticMarkup(
    <PublicCourseScrcBadge provided tutorName="示範助教" onView={() => {}} />,
  );
  assert.match(clickable, /查看 示範助教 的 SCRC/);
  assert.match(clickable, /查看 SCRC/);
  assert.doesNotMatch(clickable, /href=/);
});

test('initial document modal includes the named person but no document URL or image before its effect runs', () => {
  const markup = renderToStaticMarkup(
    <PublicCourseScrcDialog
      courseId={query.courseId}
      sessionId={query.sessionId}
      person={{ id: 'person-1', scrc_ref: query.ref }}
      tutorName="示範導師"
      onClose={() => {}}
    />,
  );
  assert.match(markup, /示範導師 · SCRC 文件/);
  assert.match(markup, /請自行核對文件內容及有效期/);
  assert.match(markup, /正在讀取文件/);
  assert.doesNotMatch(markup, /<img|href=|https:/);
});

test('one explicit document resolution uses a same-origin uncached GET without document prefetch or business writes', async () => {
  let calls = 0;
  const url = await fetchPublicCourseScrc(query, undefined, async (input, init) => {
    calls++;
    assert.equal(
      input,
      `/api/portal/v1/public-course-scrc?courseId=course-1&sessionId=session-1&ref=${query.ref}`,
    );
    assert.equal(init?.method, 'GET');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.credentials, 'same-origin');
    assert.ok(init?.signal);
    assert.equal(init?.body, undefined);
    return json({ url: 'https://example.test/fixture.pdf?synthetic=1' });
  });
  assert.equal(url, 'https://example.test/fixture.pdf?synthetic=1');
  assert.equal(calls, 1);
});

test('malformed references never make a request and non-HTTPS or credential-bearing responses never become viewable', async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls++;
    return json({});
  };
  for (const ref of ['', 'a'.repeat(63), 'A'.repeat(64), 'g'.repeat(64)]) {
    assert.equal(validPublicScrcRef(ref), false);
    await assert.rejects(fetchPublicCourseScrc({ ...query, ref }, undefined, fetcher));
  }
  assert.equal(calls, 0);
  for (const url of [
    'http://example.test/doc',
    'javascript:alert(1)',
    'data:text/html,private',
    'https://user:secret@example.test/doc',
    '/relative',
  ]) {
    await assert.rejects(
      fetchPublicCourseScrc(query, undefined, async () => json({ url })),
      /格式無效/,
    );
  }
});

test('outdated or inaccessible documents report an error, never retry, and never expose response details', async () => {
  for (const status of [403, 404, 409, 410, 503]) {
    let calls = 0;
    await assert.rejects(
      fetchPublicCourseScrc(query, undefined, async () => {
        calls++;
        return json({ message: 'private diagnostic' }, status);
      }),
      (error) => error instanceof Error && !error.message.includes('private diagnostic'),
    );
    assert.equal(calls, 1);
  }
  await assert.rejects(
    fetchPublicCourseScrc(query, undefined, async () => new Response('private broken body')),
    (error) => error instanceof Error && !error.message.includes('private'),
  );
});

test('closing or changing the modal aborts an outstanding read and a late response cannot reveal its old URL', async () => {
  const controller = new AbortController();
  let upstreamSignal!: AbortSignal;
  let calls = 0;
  let resolve!: (value: Response) => void;
  const pending = fetchPublicCourseScrc(query, controller.signal, async (_input, init) => {
    calls++;
    upstreamSignal = init?.signal as AbortSignal;
    return new Promise<Response>((done) => {
      resolve = done;
    });
  });
  controller.abort();
  assert.equal(upstreamSignal.aborted, true);
  resolve(json({ url: 'https://example.test/old-document.pdf' }));
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls, 1);
  await assert.rejects(
    fetchPublicCourseScrc(query, controller.signal, async () => {
      calls++;
      return json({});
    }),
    { name: 'AbortError' },
  );
  assert.equal(calls, 1);
});
