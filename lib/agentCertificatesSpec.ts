const id = { type: 'string', minLength: 1, maxLength: 100 };
const error = {
  description:
    'No confirmed operation. Inspect error.code; an uncertain POST must be reconciled with the same Idempotency-Key and body.',
};
const responses = {
  '200': {
    description: 'Confirmed result or bounded page. Follow nextOffset until null; a short page is not the end.',
  },
  '400': error,
  '401': error,
  '403': error,
  '409': error,
  '413': error,
  '422': error,
  '429': error,
  '503': error,
};
const query = (name: string) => ({
  name,
  in: 'query',
  required: false,
  schema:
    name === 'limit'
      ? { type: 'integer', minimum: 1, maximum: 100, default: 25 }
      : name === 'offset'
        ? { type: 'integer', minimum: 0, maximum: 10000, default: 0 }
        : ['fromDate', 'toDate'].includes(name)
          ? { type: 'string', format: 'date' }
          : name === 'type'
            ? { type: 'string', enum: ['Certificate'] }
            : name === 'status'
              ? {
                  type: 'string',
                  enum: ['Pending', 'Pending Payment', 'Partially Confirmed', 'Confirmed', 'Shipped', 'Completed'],
                }
              : id,
});
const object = (properties: Record<string, object>, required: string[]) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});

export const certificatePaths = {
  '/certificate-catalog': {
    get: {
      operationId: 'listCertificateCatalog',
      'x-required-scope': 'certificates:read',
      summary:
        'List certificate items for an eligible Portal administrator. No student data or account credentials.',
      parameters: ['branchId', 'itemId', 'limit', 'offset'].map(query),
      responses,
    },
  },
  '/certificate-applications': {
    get: {
      operationId: 'listCertificateApplications',
      'x-required-scope': 'certificates:read',
      summary: 'Read certificate application status for a permitted school branch.',
      description:
        'Admin home branch only; master may explicitly select another permitted non-warehouse branch. Supply requestId or an inclusive Hong Kong fromDate/toDate range of at most 93 days. Returns safe student/request fields only, including studentName and accountLoginId when filled on the application form (never passwords).',
      parameters: ['branchId', 'requestId', 'fromDate', 'toDate', 'status', 'type', 'limit', 'offset'].map(query),
      responses,
    },
    post: {
      operationId: 'submitCertificateApplication',
      'x-required-scope': 'certificates:write',
      summary:
        'Submit a pending certificate application to HQ. Does not approve, pay, issue, ship, move stock or enrol in TQUK.',
      description:
        'Admin/master only, non-warehouse branch. Omitted branchId uses the current verified home branch. Reuse the same Idempotency-Key and complete body after any uncertain response.',
      parameters: [
        {
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
          schema: { type: 'string', minLength: 16, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' },
        },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: object(
              {
                branchId: id,
                items: {
                  type: 'array',
                  minItems: 1,
                  maxItems: 50,
                  items: object(
                    {
                      itemId: id,
                      studentName: { type: 'string', minLength: 1, maxLength: 200 },
                      completionDate: { type: 'string', format: 'date' },
                      expectedDate: { type: 'string', format: 'date' },
                      quantity: { type: 'integer', minimum: 1, maximum: 10000, default: 1 },
                      isPhysical: { type: 'boolean', default: false },
                    },
                    ['itemId', 'studentName', 'completionDate', 'expectedDate'],
                  ),
                },
              },
              ['items'],
            ),
          },
        },
      },
      responses: {
        ...responses,
        '201': {
          description:
            'Confirmed Certificate application with stable ID. New submissions start Pending; a replay may report its later status.',
        },
      },
    },
  },
};
