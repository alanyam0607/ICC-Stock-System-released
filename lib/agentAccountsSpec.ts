const id = { type: 'string', minLength: 1, maxLength: 100 };
const json = (schema: object) => ({ 'application/json': { schema } });
const error = {
  description: 'No confirmed operation. Inspect error.code; do not assume a failed POST was not saved.',
};
const responses = {
  '200': {
    description:
      'Confirmed result or bounded query page. Follow nextOffset until null; a short page is not the end.',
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
            ? { type: 'string', enum: ['Account'] }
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

export const accountPaths = {
  '/account-catalog': {
    get: {
      operationId: 'listAccountCatalog',
      'x-required-scope': 'accounts:read',
      summary:
        'Programming-account catalogue for eligible Portal administrators. No passwords or account credentials.',
      parameters: ['branchId', 'itemId', 'limit', 'offset'].map(query),
      responses,
    },
  },
  '/account-requests': {
    get: {
      operationId: 'listAccountRequests',
      'x-required-scope': 'accounts:read',
      summary:
        'Programming-account request status in the selected permitted branch. Items include studentName and accountLoginId when filled; never returns account passwords.',
      description:
        'Master/admin only; warehouse branches are excluded. Admin uses their home branch. Master may select an allowed branch. Supply requestId or an inclusive Hong Kong fromDate/toDate range of at most 93 days.',
      parameters: ['branchId', 'requestId', 'fromDate', 'toDate', 'status', 'type', 'limit', 'offset'].map(query),
      responses,
    },
    post: {
      operationId: 'submitAccountRequest',
      'x-required-scope': 'accounts:write',
      summary:
        'Submit a pending programming-account application to HQ. Does not create login credentials, approve, pay, ship or alter stock.',
      description:
        'Master/admin only, non-warehouse branch. Omitted branchId uses the verified owner home branch; admin cannot override it. Generate one key per new application and reuse the same key and body to reconcile an uncertain result.',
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
        content: json(
          object(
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
                    quantity: { type: 'integer', minimum: 1, maximum: 10000, default: 1 },
                    effectiveDate: { type: 'string', format: 'date' },
                    expectedDate: { type: 'string', format: 'date' },
                  },
                  ['itemId', 'studentName', 'effectiveDate', 'expectedDate'],
                ),
              },
            },
            ['items'],
          ),
        ),
      },
      responses: {
        ...responses,
        '201': {
          description:
            'Confirmed pending Account application. Stable ID for the same key; no downstream fulfilment.',
        },
      },
    },
  },
};
