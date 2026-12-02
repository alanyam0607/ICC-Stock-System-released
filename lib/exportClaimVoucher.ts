import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import { voucherFileName } from './voucherFileName';
import type { Voucher } from '../components/ClaimVoucher';

export async function exportClaimVoucher(element: HTMLDivElement, claim: Voucher) {
  await document.fonts.ready;
  const receipt = element.querySelector('img');
  const missing =
    receipt &&
    (await receipt.decode().then(
      () => false,
      () => true,
    ));
  if (missing && receipt.src.startsWith('data:')) throw new Error('無法讀取單據影像。');
  const canvas = await html2canvas(element, {
    onclone(_document, copy) {
      const imageBlock = copy.querySelector('img')?.parentElement;
      if (missing && imageBlock) imageBlock.textContent = '未能顯示單據影像，請另附單據副本。';
    },
    scale: 2,
    useCORS: true,
    logging: false,
    backgroundColor: '#ffffff',
  });

  const imgData = canvas.toDataURL('image/png');
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  const pdfWidth = pdf.internal.pageSize.getWidth(); // 210
  const pdfHeight = pdf.internal.pageSize.getHeight(); // 297
  const margin = 8;
  const availableWidth = pdfWidth - margin * 2; // 194
  const availableHeight = pdfHeight - margin * 2; // 281

  let renderWidth = availableWidth;
  let renderHeight = (canvas.height * availableWidth) / canvas.width;

  if (renderHeight > availableHeight) {
    renderWidth = (canvas.width * availableHeight) / canvas.height;
    renderHeight = availableHeight;
    const xOffset = margin + (availableWidth - renderWidth) / 2;
    pdf.addImage(imgData, 'PNG', xOffset, margin, renderWidth, renderHeight);
  } else {
    pdf.addImage(imgData, 'PNG', margin, margin, renderWidth, renderHeight);
  }

  const claimCode =
    claim.claimNumber || (claim.id.startsWith('CLM-') ? claim.id : `CLM-${claim.id.slice(-6).toUpperCase()}`);
  const fileName = voucherFileName(claimCode, claim.applicantName, claim.title, !!claim.isPhysical);
  return { blob: pdf.output('blob'), fileName };
}
