// Amounts: RP Shop gives 2-decimal strings ('12.50'); Stripe wants integers in the currency's smallest unit.
// Lists as WooCommerce Stripe Gateway 11.3.0 (WC_Stripe_Currency_Code).
const ZERO = ['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'];
const THREE = ['BHD', 'JOD', 'KWD', 'OMR', 'TND'];
const AMOUNT_RE = /^\d{1,9}(\.\d{1,3})?$/;

const digits = (currency) => {
  const c = String(currency || '').toUpperCase();
  return ZERO.includes(c) ? 0 : THREE.includes(c) ? 3 : 2;
};

// '12.50' -> 1250 (USD), '1250' (JPY) -> 1250, '1.23' (KWD) -> 1230 (Stripe wants the last digit 0). NaN when unreadable.
// RP Shop always sends 2 decimals; a third decimal on a 2-decimal currency is cut, not rounded.
function toStripe(amount, currency) {
  const s = String(amount === undefined || amount === null ? '' : amount).trim();
  if (!AMOUNT_RE.test(s)) return NaN;
  const [whole, frac = ''] = s.split('.');
  const d = digits(currency);
  const padded = (frac + '000').slice(0, Math.max(d, 0));
  let n = Number(whole) * Math.pow(10, d) + (d ? Number(padded) : 0);
  // Zero-decimal currencies: any fraction rounds (half up), as WooCommerce did with round().
  if (d === 0 && frac && Number('0.' + frac) >= 0.5) n += 1;
  if (d === 3) n = Math.round(n / 10) * 10;
  return n;
}

// 1250 (USD) -> '12.50' (always 2 decimals for RP Shop; zero-decimal currencies -> '1250.00'). Integer maths only.
function fromStripe(minor, currency) {
  const n = Number(minor);
  if (!Number.isInteger(n) || n < 0) return '';
  const d = digits(currency);
  // Hundredths of the main unit: three-decimal amounts round half up (1235 -> 124 -> '1.24').
  const cents = d === 0 ? n * 100 : d === 3 ? Math.floor((n + 5) / 10) : n;
  return Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0');
}

// Fee and net for order meta (WooCommerce wrote them as decimals in the balance currency).
function decimal(minor, currency) {
  const n = Number(minor);
  if (!Number.isFinite(n)) return '';
  const d = digits(currency);
  return (n / Math.pow(10, d)).toFixed(d);
}

module.exports = { toStripe, fromStripe, decimal, digits };
