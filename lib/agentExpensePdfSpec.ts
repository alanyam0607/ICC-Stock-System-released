/** Public contract only. Downloading a printable form never submits another claim. */
export const expensePdfDescriptorSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['method', 'path', 'fileName', 'contentType'],
  properties: {
    method: { type: 'string', const: 'GET' },
    path: {
      type: 'string',
      pattern: '^/me/expenses/[A-Za-z0-9_-]{1,100}/pdf$',
      description:
        'Append this path to the trusted configured API baseUrl, preserving its /api/agent/v1 prefix. This is not a public URL and must not replace the base pathname.',
    },
    fileName: {
      type: 'string',
      minLength: 1,
      description:
        'Server-sanitized official Portal voucher filename, such as ICanCode_實體單交收表_CLM-YYMM-XXXX_Name_Title.pdf or ICanCode_電子單會計憑證_CLM-YYMM-XXXX_Name_Title.pdf. Treat it only as a safe filename in private storage, never as a shell expression or destination path. The HTTP download header may use an ASCII ICanCode_CLM-YYMM-XXXX.pdf fallback.',
    },
    contentType: { type: 'string', const: 'application/pdf' },
  },
};

export const expenseSubmissionResultSchema = {
  type: 'object',
  required: ['requestId', 'id', 'claimNumber', 'status', 'confirmed', 'replayed', 'pdf'],
  properties: {
    requestId: { type: 'string' },
    id: { type: 'string' },
    claimNumber: { type: 'string' },
    status: {
      type: 'string',
      enum: ['pending', 'approved', 'claimed', 'rejected'],
      description: 'Current stored status. A replay may have advanced since the original submission.',
    },
    confirmed: { type: 'boolean', const: true },
    replayed: { type: 'boolean' },
    pdf: expensePdfDescriptorSchema,
  },
};
const confirmedResult = { 'application/json': { schema: expenseSubmissionResultSchema } };
export const expenseSubmissionSuccessResponses = {
  '200': {
    description:
      'Confirmed existing claim replay, including its protected PDF retrieval descriptor. Immediately GET the PDF and return the actual file privately to the same user. A PDF failure must never trigger a new submission.',
    content: confirmedResult,
  },
  '201': {
    description:
      'Confirmed new pending claim, including its protected PDF retrieval descriptor. Immediately GET the PDF and return the actual file privately to the same user. A PDF failure must never trigger a new submission.',
    content: confirmedResult,
  },
};
const error = {
  description:
    'PDF retrieval was not confirmed. The existing claim is not resubmitted or changed. Inspect requestId and error.code, then retry only GET when appropriate.',
};

export const expensePdfPaths = {
  '/me/expenses/{id}/pdf': {
    get: {
      operationId: 'downloadMySubmittedExpensePdf',
      'x-required-scope': 'expenses:write',
      'x-personal-key-only': true,
      security: [{ AgentBearer: [] }],
      summary:
        'Get the actual printable PDF for my confirmed Agent reimbursement. Return the binary file privately to the same user, never upload it publicly or substitute a text link.',
      description:
        'Use the same personal Bearer token and the original POST /me/expenses Idempotency-Key, not the image-upload key. The key, claim ID, owner and current home branch must match. Append the response pdf.path to the trusted API baseUrl, keeping /api/agent/v1. The PDF reflects the current stored claim status. Only ImgBB receipt images are automatically embedded. Inspect X-Receipt-Image; if unavailable, tell the user and attach their original receipt copy separately. Physical claims require the printed Portal handover form plus the original receipt. Do not claim an applicant has signed it. If retrieval fails, keep the confirmed claim and retry GET only; never resubmit POST /me/expenses or re-upload the image. Do not follow redirects or expose credentials.',
      parameters: [
        {
          name: 'id',
          in: 'path',
          required: true,
          schema: { type: 'string', minLength: 1, maxLength: 100 },
          description: 'Exact id from the confirmed submission result.',
        },
        {
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
          schema: { type: 'string', minLength: 16, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' },
          description:
            'The original claim-submission key. Do not generate a new key and do not use the receipt-upload key.',
        },
      ],
      responses: {
        '200': {
          description:
            'Binary printable PDF for the existing claim. Deliver as a private file attachment, not as a public upload or plain link.',
          content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
          headers: {
            'Cache-Control': { schema: { type: 'string', const: 'no-store' } },
            'X-Receipt-Image': {
              schema: { type: 'string', enum: ['embedded', 'unavailable'] },
              description:
                'embedded means the receipt image is in the PDF. unavailable means it was not embedded, including non-ImgBB links or failed downloads. Inform the user and attach their original receipt copy separately.',
            },
          },
        },
        '400': error,
        '401': error,
        '403': error,
        '404': error,
        '409': error,
        '422': error,
        '429': error,
        '503': error,
      },
    },
  },
};
