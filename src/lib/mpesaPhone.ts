/** Convert accepted Kenyan mobile inputs to the 2547XXXXXXXX form the payment API expects. */
export function normalizeMpesaPhone(raw: string): string | null {
  const compact = raw.trim().replace(/[\s-]/g, '');
  if (!compact || !/^\+?\d+$/.test(compact)) return null;

  const digits = compact.startsWith('+') ? compact.slice(1) : compact;
  let msisdn = '';

  if (compact.startsWith('+')) {
    msisdn = digits.length === 12 && digits.startsWith('2547') ? digits : '';
  } else if (digits.length === 10 && digits.startsWith('07')) {
    msisdn = `254${digits.slice(1)}`;
  } else if (digits.length === 9 && digits.startsWith('7')) {
    msisdn = `254${digits}`;
  } else if (digits.length === 12 && digits.startsWith('2547')) {
    msisdn = digits;
  }

  return /^2547\d{8}$/.test(msisdn) ? msisdn : null;
}
