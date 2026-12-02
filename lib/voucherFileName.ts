function clean(value: string, limit: number) {
  return Array.from(value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\\/:*?"<>|\[\]]/g, '_'))
    .slice(0, limit)
    .join('');
}

export function voucherFileName(code: string, name: string, title: string, physical: boolean) {
  const prefix = physical ? '實體單交收表' : '電子單會計憑證';
  return ['ICanCode', prefix, clean(code, 28), clean(name, 30), clean(title, 18)].join('_') + '.pdf';
}
