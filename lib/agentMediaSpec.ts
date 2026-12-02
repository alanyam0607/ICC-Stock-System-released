/** Public schema only. No image bytes, upload secrets or server dependencies. */
const id = { type: 'string', minLength: 1, maxLength: 100 };
const json = (schema: object) => ({ 'application/json': { schema } });
const error = {
  description: 'No confirmed upload. Inspect error.code and requestId. Do not automatically retry.',
};
const uploadResult = {
  type: 'object',
  additionalProperties: false,
  required: ['requestId', 'uploaded', 'url', 'submitted', 'replayed'],
  properties: {
    requestId: { type: 'string' },
    uploaded: { type: 'boolean', const: true },
    url: {
      type: 'string',
      format: 'uri',
      maxLength: 2048,
      description:
        'Direct public HTTPS ImgBB image URL. Keep this URL for the separate submission. Never treat it as private.',
    },
    submitted: { type: 'boolean', const: false },
    replayed: { type: 'boolean' },
  },
};
const uploadHeaders = [
  {
    name: 'Idempotency-Key',
    in: 'header',
    required: true,
    description:
      'One key for this exact file, purpose and target. Only best-effort replay for 10 minutes on the same server instance. No automatic retries, durable deduplication or cross-instance guarantee.',
    schema: { type: 'string', minLength: 16, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' },
  },
  {
    name: 'X-Confirm-ImgBB',
    in: 'header',
    required: true,
    description:
      'Send public only after the owner explicitly consents to sending this image to public third-party ImgBB. Course images can also appear on public course links.',
    schema: { type: 'string', const: 'public' },
  },
];
const imageContent = Object.fromEntries(
  ['image/jpeg', 'image/png', 'image/webp'].map((type) => [
    type,
    {
      schema: {
        type: 'string',
        format: 'binary',
        description:
          'Raw static image bytes, at most 5 MiB (5242880 bytes) and 25 megapixels. No multipart, base64 JSON, GIF, animated images or PDF. The server re-encodes the image and strips EXIF. Redact sensitive content before sending.',
      },
    },
  ]),
);
function upload(
  operationId: string,
  scope: 'expenses:write' | 'progress:write',
  summary: string,
  parameters: object[] = [],
) {
  return {
    operationId,
    summary,
    'x-required-scope': scope,
    'x-personal-key-only': true,
    'x-max-body-bytes': 5 * 1024 * 1024,
    'x-max-image-pixels': 25_000_000,
    'x-replay-ttl-seconds': 600,
    security: [{ AgentBearer: [] }],
    parameters: [...parameters, ...uploadHeaders],
    description:
      'Requires a personal key and the same ownership/assignment checks as the corresponding expense or progress operation. Ask for explicit public-upload consent first. Uploading does not create an expense, save lesson progress, publish a lesson photo or check anyone in. Save the returned URL, then submit separately. If that submission fails, keep and reuse the URL rather than uploading again. No automatic retry after an uncertain upload. The 10-minute cache is in-memory, per instance, best effort and may disappear on restart.',
    requestBody: { required: true, content: imageContent },
    responses: {
      '200': {
        description: 'Matching recent upload replayed. Business submission is still incomplete.',
        content: json(uploadResult),
      },
      '201': {
        description: 'Image uploaded. Business submission is still incomplete.',
        content: json(uploadResult),
      },
      '400': error,
      '401': error,
      '403': error,
      '404': error,
      '409': error,
      '413': error,
      '415': error,
      '422': error,
      '429': error,
      '502': error,
      '503': error,
      '504': error,
    },
  };
}

export const mediaPaths = {
  '/me/expenses/receipt-upload': {
    post: upload(
      'uploadMyExpenseReceipt',
      'expenses:write',
      'Upload one redacted image for my own home-branch reimbursement. Then POST /me/expenses with receiptUrl and a separate submission Idempotency-Key.',
    ),
  },
  '/course-sessions/{id}/photo-upload': {
    post: upload(
      'uploadCoursePhoto',
      'progress:write',
      'Upload one image for an assigned lesson. Then PUT /course-sessions/{id}/progress with appendPhotos and explicit public-sharing confirmation.',
      [
        { name: 'id', in: 'path', required: true, schema: id },
        {
          name: 'tutorId',
          in: 'query',
          required: true,
          schema: id,
          description:
            'Exact currently assigned tutor account ID, within this personal key’s effective progress grant.',
        },
      ],
    ),
  },
};

export const progressBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['tutorId', 'expectedProgressNote', 'progressNote'],
  description:
    'JSON request and merged patch are limited to 64 KiB, final note to 20000 characters, and the exact conditional-update query to 16 KiB. Large legacy inline images may cause 413 PROGRESS_CAS_TOO_LARGE. Keep existing evidence and use the Portal, never delete or truncate it to force a write.',
  properties: {
    tutorId: id,
    expectedProgressNote: {
      type: ['string', 'null'],
      maxLength: 20000,
      description: 'Use progress_note exactly as returned by a fresh GET. Null and empty string are different.',
    },
    progressNote: {
      type: ['string', 'null'],
      maxLength: 20000,
      description:
        'Full desired note. Null is allowed only when expectedProgressNote is also null, so a photo-only update can preserve no note. For multi_session_v1 preserve the entire structure and existing photos, changing only note text.',
    },
    appendPhotos: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      description:
        'Personal keys only. Append direct public ImgBB image URLs. Existing global and per-section photos are preserved. Structured attachments update the chosen section and the global photo list. The server deduplicates appended URLs. Keep uploaded URLs if this submission fails.',
      items: {
        type: 'string',
        format: 'uri',
        maxLength: 2048,
        description: 'A direct HTTPS i.ibb.co or i.ibb.co.com JPEG, PNG or WebP image URL.',
      },
    },
    confirmPublicSharing: {
      type: 'boolean',
      const: true,
      description:
        'Required with appendPhotos, only after explicit consent that these images may appear on a public course link.',
    },
    sectionIndex: {
      type: 'integer',
      minimum: 0,
      description:
        'Zero-based section index. Required when appending photos to existing multi_session_v1 notes. Not accepted for plain notes. The section must exist.',
    },
  },
  allOf: [
    { if: { required: ['appendPhotos'] }, then: { required: ['confirmPublicSharing'] } },
    {
      if: { properties: { progressNote: { type: 'null' } }, required: ['progressNote'] },
      then: { properties: { expectedProgressNote: { type: 'null' } } },
    },
  ],
};

export const progressResponseSchema = {
  type: 'object',
  required: ['requestId', 'confirmed', 'progressNote', 'photoCount', 'replayed'],
  properties: {
    requestId: { type: 'string' },
    confirmed: { type: 'boolean', const: true },
    progressNote: { type: ['string', 'null'] },
    photoCount: {
      type: 'integer',
      minimum: 0,
      description: 'Distinct images in the final global progress_photos list.',
    },
    replayed: { type: 'boolean' },
  },
};
