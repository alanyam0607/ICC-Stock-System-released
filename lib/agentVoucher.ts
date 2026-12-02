import { readFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ClaimVoucher } from '../components/ClaimVoucher';
import type { AgentExpensePrint } from './agentExpenses';
import { validImgBBUrl } from './agentImageUrl';
import { AgentApiError } from './agentTypes';

const limit = 8 * 1024 * 1024;
const unavailable = () =>
  new AgentApiError(503, 'PDF_UNAVAILABLE', 'The claim remains submitted. Retry only the PDF download.');

// Never let the renderer open remote URLs. Load only a bounded direct ImgBB image,
// with no redirects or credentials, and convert it to a local static bitmap.
async function receiptImage(url: string | null, fetcher: typeof fetch) {
  if (!validImgBBUrl(url)) return null;
  try {
    const response = await fetcher(url, {
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(4500),
    });
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.length;
      if (length > limit) {
        await reader.cancel();
        return null;
      }
      parts.push(chunk.value);
    }
    const data = Buffer.concat(parts);
    if (
      !['ffd8ff', '89504e'].includes(data.subarray(0, 3).toString('hex')) &&
      !(data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP')
    )
      return null;
    const { default: sharp } = await import('sharp');
    const image = await sharp(data, { limitInputPixels: 25_000_000, failOn: 'warning' })
      .rotate()
      .resize({ width: 1460, height: 800, fit: 'inside', withoutEnlargement: true })
      .timeout({ seconds: 3 })
      .png()
      .toBuffer();
    return 'data:image/png;base64,' + image.toString('base64');
  } catch {
    return null;
  }
}

let printing = false;
export async function renderAgentVoucher(row: AgentExpensePrint, fetcher: typeof fetch = fetch) {
  if (printing)
    throw new AgentApiError(429, 'PDF_BUSY', 'Another voucher is printing. Retry only this download.');
  printing = true;
  try {
    const [{ default: puppeteer }, { default: chromium }, css, script, receiptUrl] = await Promise.all([
      import('puppeteer-core'),
      import('@sparticuz/chromium'),
      readFile('voucher-runtime/voucher.css', 'utf8'),
      readFile('voucher-runtime/export.js', 'utf8'),
      receiptImage(row.receiptUrl, fetcher),
    ]);
    const c = { ...row, receiptUrl, isPhysical: row.receiptType === 'physical' };
    const markup = renderToStaticMarkup(
      createElement(ClaimVoucher, { c, tutorId: row.tutorId || '---', branchName: row.branchName }),
    );
    const linux = process.platform === 'linux';
    const executablePath = linux
      ? await chromium.executablePath()
      : '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
    const browser = await puppeteer.launch({
      executablePath,
      headless: linux ? 'shell' : true,
      pipe: true,
      timeout: 6500,
      protocolTimeout: 12000,
      env: { PATH: '/usr/bin:/bin', HOME: '/tmp', LANG: 'C.UTF-8', TZ: 'Asia/Hong_Kong' },
      args: [
        ...(linux ? ['--no-sandbox'] : []),
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-webgl',
        '--disable-background-networking',
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--disk-cache-size=1',
      ],
    });
    const timer = setTimeout(() => browser.process()?.kill('SIGKILL'), 15000).unref();
    try {
      const page = await browser.newPage();
      await page.setOfflineMode(true);
      await page.setViewport({ width: 960, height: 1200 });
      await page.setContent(`<!doctype html><html lang="zh-HK"><head><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-src 'self' about:">
        <style>${css}</style></head><body>${markup}</body></html>`);
      await page.addScriptTag({ content: script });
      const encoded = await page.evaluate(
        async (claim) => {
          const { blob } = await (window as any).VoucherExport.exportClaimVoucher(
            document.body.firstElementChild,
            claim,
          );
          if (blob.size > 8 * 1024 * 1024) throw Error('PDF too large');
          return new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.onerror = () => reject(Error('PDF read failed'));
            reader.readAsDataURL(blob);
          });
        },
        {
          id: c.id,
          claimNumber: c.claimNumber,
          title: c.title,
          applicantName: c.applicantName,
          isPhysical: c.isPhysical,
        },
      );
      const bytes = Buffer.from(encoded, 'base64');
      if (
        bytes.length > limit ||
        !bytes.toString('ascii', 0, 5).startsWith('%PDF-') ||
        !bytes.subarray(-32).toString('ascii').trimEnd().endsWith('%%EOF')
      )
        throw unavailable();
      return { bytes, embedded: !!receiptUrl };
    } finally {
      try {
        await browser.close();
      } finally {
        clearTimeout(timer);
      }
    }
  } catch {
    throw unavailable();
  } finally {
    printing = false;
  }
}
