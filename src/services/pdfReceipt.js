'use strict';
/**
 * Minimal zero-dependency PDF 1.4 invoice & receipt generator.
 * Produces valid vector-text PDF documents readable in Chrome, Edge, Acrobat, iOS, and Android.
 */

function pdfEsc(s) {
  // Type-1 Helvetica uses WinAnsiEncoding; replace non-WinAnsi chars like ₹ with "Rs." and escape delimiters
  return String(s || '')
    .replace(/₹/g, 'Rs. ')
    .replace(/×/g, 'x')
    .replace(/−|–|—/g, '-')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .slice(0, 110);
}

function fmtRs(n) {
  return 'Rs. ' + Number(n || 0).toLocaleString('en-IN');
}

function fmtOrderTime(d) {
  const dt = new Date(d || Date.now());
  return dt.toLocaleString('en-US', {
    hour: '2-digit', minute: '2-digit', hour12: true,
    day: '2-digit', month: 'long', year: 'numeric',
  });
}

function build({ order, items = [], user = {}, earnedCoupon = null }) {
  const flatOff = Number(order.flat_discount || (order.discount && !order.coupon ? order.discount : 0));
  const cpnOff = Number(order.coupon_discount || (order.coupon ? Math.max(0, Number(order.discount || 0) - flatOff) : 0));
  const payMethod = order.payment_provider === 'razorpay' ? 'Razorpay' : order.payment_provider === 'stripe' ? 'Stripe' : 'Prepaid';
  const paidOk = !['pending_payment', 'cancelled'].includes(order.status);
  const statusLabel = paidOk ? 'Successful' : order.status === 'cancelled' ? 'Cancelled' : 'Pending';
  const ship = order.ship_to || {};

  const cmds = [];
  const line = (x1, y1, x2, y2, w = 0.6, dashed = false) => {
    cmds.push('q');
    cmds.push(`${w} w`);
    cmds.push(dashed ? '[4 3] 0 d' : '[] 0 d');
    cmds.push('0.84 0.85 0.87 RG');
    cmds.push(`${x1} ${y1} m ${x2} ${y2} l S`);
    cmds.push('Q');
  };
  const rectFill = (x, y, w, h, r, g, b) => {
    cmds.push(`q ${r} ${g} ${b} rg ${x} ${y} ${w} ${h} re f Q`);
  };
  const text = (x, y, str, { size = 10, bold = false, r = 0.08, g = 0.08, b = 0.08, alignRight = false } = {}) => {
    const clean = pdfEsc(str);
    const font = bold ? '/F2' : '/F1';
    const estW = clean.length * size * (bold ? 0.54 : 0.49);
    const tx = alignRight ? Math.max(54, x - estW) : x;
    cmds.push(`BT ${font} ${size} Tf ${r} ${g} ${b} rg 1 0 0 1 ${tx.toFixed(1)} ${y.toFixed(1)} Tm (${clean}) Tj ET`);
  };

  // Light card border
  cmds.push('q 0.90 0.91 0.92 RG 1 w 48 64 500 724 re S Q');
  // Header banner
  rectFill(48, 728, 500, 60, 0.07, 0.07, 0.07);
  text(72, 758, 'ETERNALHOUSE  |  TAX INVOICE & PAYMENT RECEIPT', { size: 12.5, bold: true, r: 1, g: 1, b: 1 });
  text(72, 742, 'Est. 2019, Mumbai  |  GSTIN: 24CYDPH8967Q3ZH  |  CIN: U52100MH2019PTC123456', { size: 8.5, r: 0.78, g: 0.78, b: 0.76 });

  let y = 696;
  text(72, y, paidOk ? 'Payment Successful' : 'Order Receipt (' + statusLabel + ')', { size: 18, bold: true });
  // Green status pill box on right
  if (paidOk) rectFill(456, y - 4, 68, 19, 0.09, 0.64, 0.29);
  else rectFill(456, y - 4, 68, 19, 0.45, 0.45, 0.45);
  text(468, y + 2, statusLabel, { size: 9.5, bold: true, r: 1, g: 1, b: 1 });

  y -= 18;
  line(72, y, 524, y, 0.8, true);

  y -= 24;
  text(72, y, 'Payment Details', { size: 12, bold: true });
  y -= 20;
  const kvRow = (label, val, boldVal = false) => {
    text(72, y, label, { size: 10, r: 0.45, g: 0.46, b: 0.49 });
    text(220, y, ':', { size: 10, r: 0.45, g: 0.46, b: 0.49 });
    text(524, y, val, { size: 10, bold: boldVal, alignRight: true });
    y -= 18;
  };
  kvRow('Invoice Number', order.order_no, true);
  kvRow('Order Time', fmtOrderTime(order.paid_at || order.created_at));
  kvRow('Payment Method', payMethod);
  kvRow('Payment Status', statusLabel, true);
  if (order.provider_payment_id) kvRow('Transaction ID', order.provider_payment_id);
  kvRow('Amount', fmtRs(order.total), true);

  y -= 6;
  line(72, y, 524, y, 0.8, true);
  y -= 24;
  text(72, y, 'Product Details', { size: 12, bold: true });
  y -= 20;

  for (const it of items.slice(0, 14)) {
    const nm = `${String(it.name || '').slice(0, 36)} x${it.qty}`;
    kvRow(nm, fmtRs(Number(it.price_inr) * Number(it.qty)));
  }
  if (flatOff > 0) kvRow('Flat Bag Discount', '-' + fmtRs(flatOff));
  if (cpnOff > 0) kvRow(`Coupon (${order.coupon || 'REWARD'})`, '-' + fmtRs(cpnOff));
  kvRow('Delivery Charges', Number(order.shipping) > 0 ? fmtRs(order.shipping) : 'Free');

  line(72, y + 4, 524, y + 4, 0.6, false);
  y -= 14;
  text(72, y, 'Total Amount', { size: 11.5, bold: true });
  text(524, y, fmtRs(order.total), { size: 12, bold: true, alignRight: true });

  y -= 28;
  line(72, y, 524, y, 0.6, true);
  y -= 20;
  text(72, y, 'Customer & Shipping Address', { size: 10.5, bold: true });
  y -= 16;
  text(72, y, `${ship.name || user.name || 'Customer'}  (${user.email || ''})`, { size: 9.5, r: 0.25, g: 0.25, b: 0.27 });
  y -= 14;
  text(72, y, `${ship.line1 || ''}, ${ship.city || ''}, ${ship.state || ''} ${ship.pin || ''}  |  Tel: ${ship.phone || ''}`, { size: 9, r: 0.35, g: 0.35, b: 0.38 });
  if (ship.gstin) {
    y -= 14;
    text(72, y, `Buyer GSTIN (Tax Invoice): ${String(ship.gstin).toUpperCase()}`, { size: 9, bold: true, r: 0.18, g: 0.18, b: 0.20 });
  }
  if (earnedCoupon && earnedCoupon.code) {
    y -= 18;
    text(72, y, `Savana Reward Coupon Earned: ${earnedCoupon.code} (Save ${fmtRs(earnedCoupon.discount_rs)} / ${earnedCoupon.discount_pct}% off)`, { size: 9.5, bold: true, r: 0.08, g: 0.50, b: 0.24 });
  }
  text(72, 98, 'Registered Office: 402, Sunrise Industrial Estate, LBS Marg, Bhandup West, Mumbai 400078', { size: 8, r: 0.40, g: 0.41, b: 0.44 });
  text(72, 83, 'Since 2013 | Free cancellation before dispatch | Dispatch Mon-Sat within 24h | Delivery 7-10 working days (9-15d track).', { size: 8, r: 0.48, g: 0.49, b: 0.52 });

  const stream = cmds.join('\n');
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n',
    '6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n',
  ];

  let out = '%PDF-1.4\n';
  const offsets = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += o;
  }
  const xrefPos = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    out += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

module.exports = { build };
