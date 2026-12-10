const string = { type: 'string' };
const query = (names: string[]) =>
  names.map((name) => ({
    name,
    in: 'query',
    required: false,
    schema: ['limit', 'offset'].includes(name)
      ? { type: 'integer', minimum: name === 'limit' ? 1 : 0, maximum: name === 'limit' ? 100 : 10000 }
      : string,
  }));
const response = {
  '200': { description: 'Confirmed scoped result.' },
  '400': { description: 'Invalid input.' },
  '401': { description: 'Agent authentication required.' },
  '403': { description: 'Role, branch or scope is not permitted.' },
  '409': { description: 'Conflict; read the current application before retrying.' },
  '503': { description: 'Result unconfirmed; reconcile writes before retrying.' },
};
const read = (operationId: string, description: string, names: string[]) => ({
  get: {
    operationId,
    description,
    'x-required-scope': 'exams:read',
    parameters: query(names),
    responses: response,
  },
});
const item = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'array',
  minItems: 1,
  maxItems: 50,
  items: { type: 'object', additionalProperties: false, properties, required },
});
export const examPaths = {
  '/exams/catalog': read(
    'listExamCatalog',
    'Existing exam catalogue IDs. Requires a master or non-warehouse administrator in the permitted branch.',
    ['branchId', 'itemId', 'limit', 'offset'],
  ),
  '/exams/tquk-courses': read(
    'listTqukCourses',
    'The same exact course choices used by Portal TQUK registration.',
    ['branchId'],
  ),
  '/exams/dates': read(
    'listOfficialExamDates',
    'Official Hong Kong exam dates and inclusive blocked time slots. Supply fromDate/toDate (YYYY-MM-DD; at most 93 days).',
    ['branchId', 'fromDate', 'toDate', 'limit', 'offset'],
  ),
  '/exams/applications': {
    ...read(
      'listExamApplications',
      'Own originating-branch Exam/TQUK status and safe student fields, including studentName, accountLoginId (sourced directly from the application form when filled; never inferred), and itemsHash for conditional exam-date signup. Supply requestId or an inclusive HK date range. Never returns account passwords or sensitive personal data.',
      ['branchId', 'requestId', 'fromDate', 'toDate', 'status', 'type', 'limit', 'offset'],
    ),
    post: {
      operationId: 'submitExamApplication',
      'x-required-scope': 'exams:write',
      description:
        'Create a Pending exam application or TQUK course registration. Does not approve, pay, register an official exam date or issue credentials. Admin branch is derived from the account; master may select an allowed non-warehouse branch. Same-key retries reconcile the original row.',
      parameters: [
        {
          in: 'header',
          name: 'Idempotency-Key',
          required: true,
          schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{16,128}$' },
        },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              oneOf: [
                {
                  type: 'object',
                  additionalProperties: false,
                  required: ['kind', 'items'],
                  properties: {
                    kind: { const: 'Exam' },
                    branchId: string,
                    items: item(
                      {
                        itemId: string,
                        studentName: string,
                        accountUser: string,
                        examDate: { type: 'string', format: 'date' },
                      },
                      ['itemId', 'studentName', 'accountUser', 'examDate'],
                    ),
                  },
                },
                {
                  type: 'object',
                  additionalProperties: false,
                  required: ['kind', 'items'],
                  properties: {
                    kind: { const: 'TQUK' },
                    branchId: string,
                    items: item(
                      {
                        studentName: string,
                        enLastName: string,
                        enFirstName: string,
                        dob: string,
                        parentPhone: string,
                        courseName: string,
                      },
                      ['enLastName', 'enFirstName', 'courseName'],
                    ),
                  },
                },
              ],
            },
          },
        },
      },
      responses: { ...response, '201': { description: 'New Pending application confirmed.' } },
    },
  },
  '/exams/applications/{id}/exam-date': {
    put: {
      operationId: 'requestTqukExamDate',
      'x-required-scope': 'exams:write',
      description:
        'Submit an entire Completed TQUK registration for official exam-date review, changing status to Partially Confirmed. Uses itemsHash from a fresh lookup, preserves original items and validates completion dates and official opening/blocked times. No partial-student split, approval, payment or attendance changes. Identical already-recorded date/time is confirmed without another write.',
      parameters: [{ in: 'path', name: 'id', required: true, schema: string }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['expectedItemsHash', 'examDate', 'examTime'],
              properties: {
                branchId: string,
                expectedItemsHash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
                examDate: { type: 'string', description: 'YYYY-MM-DD or the original official DD/MM/YYYY date.' },
                examTime: { type: 'string', pattern: '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' },
              },
            },
          },
        },
      },
      responses: response,
    },
  },
};
