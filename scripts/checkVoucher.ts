import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { renderAgentVoucher } from '../lib/agentVoucher';
import type { AgentExpensePrint } from '../lib/agentExpenses';

async function verify() {
  if (process.platform === 'linux') {
    const fonts = execFileSync('fc-list', [':lang=zh-hk', 'family'], {encoding:'utf8'});
    assert.match(fonts, /Noto Sans CJK/);
  }
  const sample: AgentExpensePrint = {
    id: 'AGENT-EXPENSE-' + 'ab'.repeat(32),
    claimNumber: 'CLM-2612-TEST',
    applicantName: '陳大文',
    applicantRole: 'tutor',
    tutorId: '12345',
    branchName: '測試分校',
    title: '課堂教材及文具',
    category: '教材雜費',
    amount: 123.45,
    receiptType: 'physical',
    receiptUrl: 'https://i.ibb.co/fixture/sample.png',
    physicalReceiptReceived: false,
    notes: '模擬單據，僅供排版測試。',
    status: 'pending',
    createdAt: '2026-12-02T08:00:00Z',
    reviewedAt: null,
    reviewedBy: null,
  };
  const image = await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="460"><rect width="300" height="460" fill="#effafa"/><text x="50" y="200" font-size="20">TEST RECEIPT</text><text x="50" y="240" font-size="20">HK$ 123.45</text></svg>',
    ),
  )
    .png()
    .toBuffer();
  const pdf = await renderAgentVoucher(sample, async () => new Response(new Uint8Array(image)));
  assert.ok(pdf.embedded && pdf.bytes.length > 10000);
  if (process.argv[2]) {
    await writeFile(process.argv[2] + '/physical.pdf', pdf.bytes);
    const electronic = await renderAgentVoucher({ ...sample, receiptUrl: null, receiptType: 'electronic' });
    assert.equal(electronic.embedded, false);
    await writeFile(process.argv[2] + '/electronic.pdf', electronic.bytes);
  }
  console.log('Portal claim voucher rendering verified with synthetic data.');
}
verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
