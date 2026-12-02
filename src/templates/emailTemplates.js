'use strict';
/**
 * Dynamic HTML Email Templates for EternalHouse (sent via Brevo SMTP from "EternalHouse <eternalhouse66@gmail.com>").
 * All templates output complete, inline-styled, responsive HTML documents compatible with Gmail, Outlook & Apple Mail.
 */
const trackingSvc = require('../services/tracking');

const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');

function resolveName(rawName, email) {
  const n = String(rawName || '').trim();
  if (n && !n.includes('@')) return n;
  const src = n.includes('@') ? n.split('@')[0] : (String(email || '').split('@')[0] || '');
  const cleaned = src.replace(/[._-]+/g, ' ').trim();
  if (!cleaned) return 'Valued Customer';
  return cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function firstWord(fullName) {
  return String(fullName || '').trim().split(/\s+/)[0] || 'Valued Customer';
}

function fmtDate(d) {
  return new Date(d || Date.now()).toLocaleDateString('en-IN', {
    weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata',
  });
}

function fmtDateTime(d) {
  return new Date(d || Date.now()).toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata',
  }) + ' IST';
}

function defaultStoreUrl(opts) {
  return String((opts && opts.storeUrl) || process.env.UI_ORIGIN || 'http://localhost:3000').replace(/\/+$/, '');
}

function badgePill(label, tone = 'dark') {
  const styles = {
    gold: 'background:#fef3c7;color:#92400e;border:1px solid #f59e0b;',
    ok: 'background:#dcfce7;color:#166534;border:1px solid #86efac;',
    warn: 'background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;',
    info: 'background:#dbeafe;color:#1e40af;border:1px solid #93c5fd;',
    dark: 'background:#f4efe6;color:#111111;border:1px solid #c9a45c;',
  }[tone] || 'background:#f4efe6;color:#111111;border:1px solid #c9a45c;';
  return `<span style="display:inline-block;padding:4px 11px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;${styles}">${esc(label)}</span>`;
}

function shell({ eyebrow = 'ETERNALHOUSE · STYLE NEVER DIES', headline = '', preheader = '', bodyHtml = '', storeUrl = 'http://localhost:3000' }) {
  const safeStore = esc(storeUrl);
  return (
    '<!DOCTYPE html>' +
    '<html lang="en">' +
    '<head>' +
      '<meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      `<title>${esc(headline || 'EternalHouse')}</title>` +
    '</head>' +
    '<body style="margin:0;padding:0;background-color:#f3efe9;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;color:#111111;-webkit-font-smoothing:antialiased">' +
      (preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px">${esc(preheader)}</div>` : '') +
      '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f3efe9;padding:28px 12px">' +
        '<tr><td align="center">' +
          '<table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;width:100%;background-color:#ffffff;border:1px solid #e2ddd3;border-radius:14px;overflow:hidden;box-shadow:0 12px 32px rgba(17,17,17,0.06)">' +
            '<tr><td style="background-color:#111111;padding:22px 28px">' +
              '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>' +
                `<td><a href="${safeStore}" style="text-decoration:none;color:#ffffff;font-size:15px;font-weight:800;letter-spacing:.26em">ETERNALHOUSE</a></td>` +
                '<td align="right" style="font-size:10px;letter-spacing:.18em;color:#c9a45c;font-weight:700;text-transform:uppercase">Style Never Dies</td>' +
              '</tr></table>' +
            '</td></tr>' +
            '<tr><td style="padding:28px 28px 10px 28px">' +
              `<p style="margin:0 0 8px 0;font-size:11px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:#a07c36">${esc(eyebrow)}</p>` +
              `<h1 style="margin:0 0 14px 0;font-size:24px;line-height:1.25;font-weight:700;color:#111111">${esc(headline)}</h1>` +
              bodyHtml +
            '</td></tr>' +
            '<tr><td style="padding:18px 28px 24px 28px;background-color:#faf8f4;border-top:1px solid #ece7df">' +
              '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>' +
                '<td style="font-size:12px;line-height:1.65;color:#6b665d">' +
                  'Need help with sizing or tracking? Reply to <a href="mailto:eternalhouse66@gmail.com" style="color:#111111;font-weight:600;text-decoration:underline">eternalhouse66@gmail.com</a>.<br>' +
                  `<a href="${safeStore}/shop" style="color:#6b665d;text-decoration:none">Shop</a> &nbsp;·&nbsp; <a href="${safeStore}/orders" style="color:#6b665d;text-decoration:none">Track Orders</a> &nbsp;·&nbsp; <a href="${safeStore}/coupons" style="color:#6b665d;text-decoration:none">Savana Coupons</a> &nbsp;·&nbsp; <a href="${safeStore}/policies" style="color:#6b665d;text-decoration:none">Shipping &amp; Cancellation Policy</a>` +
                '</td>' +
                '<td align="right" valign="top" style="font-size:11px;color:#9a9387;white-space:nowrap">© 2026 EternalHouse</td>' +
              '</tr></table>' +
              '<p style="margin:12px 0 0 0;padding-top:10px;border-top:1px dashed #e2ddd3;font-size:10.5px;line-height:1.6;color:#857f74">' +
                '<b>Established 2019 · Mumbai</b> &nbsp;·&nbsp; Since 2013 · Bhandup West, Mumbai · Now shipping pan-India<br>' +
                'Registered office: 402, Sunrise Industrial Estate, LBS Marg, Bhandup West, Mumbai 400078<br>' +
                'GSTIN: 24CYDPH8967Q3ZH &nbsp;·&nbsp; CIN: U52100MH2019PTC123456' +
              '</p>' +
            '</td></tr>' +
          '</table>' +
        '</td></tr>' +
      '</table>' +
    '</body>' +
    '</html>'
  );
}

/**
 * Dynamic HTML Welcome Email (sent automatically when a new user signs up).
 */
function welcomeHtml(userOrName, opts = {}) {
  const userObj = (userOrName && typeof userOrName === 'object') ? userOrName : { name: userOrName };
  const storeUrl = defaultStoreUrl(opts);
  const email = userObj.email || opts.email || '';
  const username = String(userObj.username || '').trim();
  const phone = String(userObj.phone || '').trim();
  const fullName = resolveName(userObj.name || username, email);
  const first = firstWord(fullName);
  const joined = fmtDate(opts.joinedAt || userObj.created_at || new Date());

  const bodyHtml =
    `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.65;color:#2c2a27">Hi <b>${esc(fullName)}</b>,</p>` +
    '<p style="margin:0 0 20px 0;font-size:14.5px;line-height:1.65;color:#44403c">' +
      'Welcome to <b>EternalHouse</b>. Your account is now active and ready to explore 1,200+ curated sneakers, outfits, eyewear, watches, and essentials.' +
    '</p>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#faf8f4;border:1px solid #e7e1d6;border-radius:10px;margin:0 0 20px 0">' +
      '<tr><td style="padding:16px 18px">' +
        '<p style="margin:0 0 10px 0;font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#8c6d2f">Your Account Summary</p>' +
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:13px;line-height:1.8">' +
          `<tr><td style="color:#6b665d;width:42%">Name</td><td align="right" style="font-weight:600;color:#111111">${esc(fullName)}</td></tr>` +
          (username && username !== fullName ? `<tr><td style="color:#6b665d">Username</td><td align="right" style="font-weight:600;color:#111111">${esc(username)}</td></tr>` : '') +
          (email ? `<tr><td style="color:#6b665d">Registered Email</td><td align="right" style="font-weight:600;color:#111111">${esc(email)}</td></tr>` : '') +
          (phone ? `<tr><td style="color:#6b665d">Phone Number</td><td align="right" style="font-weight:600;color:#111111">${esc(phone)}</td></tr>` : '') +
          `<tr><td style="color:#6b665d">Member Since</td><td align="right" style="font-weight:600;color:#111111">${esc(joined)}</td></tr>` +
          `<tr><td style="color:#6b665d">Account Status</td><td align="right">${badgePill('Active Member', 'ok')}</td></tr>` +
        '</table>' +
      '</td></tr>' +
    '</table>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 22px 0">' +
      '<tr><td style="padding:14px 16px;border-left:3px solid #c9a45c;background:#fffdf9;border-radius:0 8px 8px 0">' +
        '<p style="margin:0 0 6px 0;font-size:13.5px;font-weight:700;color:#111111">Member Perks Unlocked</p>' +
        '<p style="margin:0;font-size:13px;line-height:1.65;color:#57534e">' +
          '• <b>Flat ₹50 Instant Off</b> automatically applied on every shopping bag<br>' +
          '• <b>Savana Reward Coupons</b> unlocked after every order placed (up to ₹50 off)<br>' +
          '• <b>Flat ₹49 Pan-India Delivery</b> (Free above ₹499) · 9–15 day tracking &amp; instant GST PDF invoices' +
        '</p>' +
      '</td></tr>' +
    '</table>' +
    '<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:4px 0 18px 0"><tr>' +
      `<td style="padding-right:10px"><a href="${esc(storeUrl)}/shop" style="display:inline-block;padding:12px 22px;background:#111111;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600">Explore Collection →</a></td>` +
      `<td><a href="${esc(storeUrl)}/coupons" style="display:inline-block;padding:12px 18px;background:#f4efe6;color:#111111;border:1px solid #d8cfb8;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600">View Perks</a></td>` +
    '</tr></table>';

  return shell({
    eyebrow: 'NEW MEMBER WELCOME',
    headline: `Welcome to EternalHouse, ${first}`,
    preheader: `Hi ${first}, your EternalHouse account is active — explore our collection & perks inside.`,
    bodyHtml,
    storeUrl,
  });
}

/**
 * Dynamic HTML Order Placed & Tracking Email (sent automatically once an order is confirmed/paid).
 */
function orderReceiptHtml(order = {}, items = [], couponOrNote = null, opts = {}) {
  const storeUrl = defaultStoreUrl(opts);
  const ship = order.ship_to || {};
  const userObj = opts.user || {};
  const email = userObj.email || opts.email || '';
  const customerName = resolveName(userObj.name || ship.name, email);
  const first = firstWord(customerName);

  const trk = opts.tracking || (order.order_no ? trackingSvc.build(order) : null);
  const couponObj = (couponOrNote && typeof couponOrNote === 'object') ? couponOrNote : null;
  const noteStr = typeof couponOrNote === 'string' ? couponOrNote : '';

  const subtotalCalc = (items || []).reduce((s, it) => s + Number(it.price_inr || 0) * Number(it.qty || 1), 0);
  const subtotal = Number(order.subtotal || subtotalCalc || order.total || 0);
  const flatOff = Number(order.flat_discount || (order.discount && !order.coupon ? order.discount : 0));
  const cpnOff = Number(order.coupon_discount || (order.coupon ? Math.max(0, Number(order.discount || 0) - flatOff) : 0));
  const shipping = Number(order.shipping || 0);
  const totalPaid = Number(order.total || Math.max(0, subtotal - flatOff - cpnOff + shipping));
  const payMethod = order.payment_provider === 'razorpay' ? 'Razorpay' : order.payment_provider === 'stripe' ? 'Stripe' : 'Online Prepaid';
  const placedAt = fmtDateTime(order.paid_at || order.created_at || new Date());

  const itemRows = (items || []).map((i) => {
    const qty = Number(i.qty || 1);
    const lineTotal = Number(i.price_inr || 0) * qty;
    return (
      '<tr>' +
        '<td style="padding:11px 0;border-bottom:1px solid #eeeae2">' +
          `<div style="font-size:13.5px;font-weight:600;color:#111111">${esc(i.name)}</div>` +
          `<div style="font-size:12px;color:#78716c;margin-top:2px">${i.brand ? esc(i.brand) + ' · ' : ''}Qty: ${qty} × ${inr(i.price_inr)}</div>` +
        '</td>' +
        `<td align="right" valign="top" style="padding:11px 0;border-bottom:1px solid #eeeae2;font-size:13.5px;font-weight:700;color:#111111;white-space:nowrap">${inr(lineTotal)}</td>` +
      '</tr>'
    );
  }).join('');

  const orderLink = `${storeUrl}/orders/${encodeURIComponent(order.order_no || '')}`;
  const pdfLink = `${storeUrl}/orders/${encodeURIComponent(order.order_no || '')}/receipt.pdf`;

  const shipLine = [ship.line1, ship.city, ship.state, ship.pin].filter(Boolean).join(', ');

  const trackingCard = trk ? (
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#141311;color:#ffffff;border-radius:10px;margin:0 0 20px 0">' +
      '<tr><td style="padding:18px 20px">' +
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">' +
          '<tr>' +
            '<td>' +
              '<p style="margin:0 0 4px 0;font-size:10px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:#c9a45c">Live Shipment &amp; Track ID</p>' +
              `<p style="margin:0;font-size:18px;font-weight:700;letter-spacing:.04em;color:#ffffff">${esc(trk.shipmentId)}</p>` +
            '</td>' +
            `<td align="right" valign="top">${badgePill('Confirmed', 'gold')}</td>` +
          '</tr>' +
        '</table>' +
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:12px;border-top:1px solid rgba(255,255,255,0.14);padding-top:10px;font-size:12.5px;line-height:1.75;color:#e7e5e4">' +
          `<tr><td style="color:#a8a29e;width:42%">Forward Ref ID</td><td align="right" style="font-weight:600;color:#ffffff">${esc(trk.forwardId)}</td></tr>` +
          `<tr><td style="color:#a8a29e">Courier Partner</td><td align="right" style="font-weight:600;color:#ffffff">${esc(trk.partner)}</td></tr>` +
          `<tr><td style="color:#a8a29e">Dispatch Route</td><td align="right" style="color:#ffffff">${esc(trk.originHub)} → ${esc(trk.destinationCity)}</td></tr>` +
          `<tr><td style="color:#a8a29e">Estimated Delivery</td><td align="right" style="font-weight:700;color:#ecd69b">${esc(fmtDate(trk.expectedDelivery))} (${trk.totalDays} days)</td></tr>` +
        '</table>' +
      '</td></tr>' +
    '</table>'
  ) : '';

  const rewardCard = couponObj && couponObj.code ? (
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f0fdf4;border:1px dashed #22c55e;border-radius:10px;margin:0 0 20px 0">' +
      '<tr><td style="padding:14px 18px">' +
        '<p style="margin:0 0 4px 0;font-size:10.5px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#15803d">Savana Reward Coupon Unlocked</p>' +
        `<p style="margin:0 0 6px 0;font-size:14px;color:#14532d">Use code <b style="display:inline-block;padding:2px 8px;background:#ffffff;border:1px solid #86efac;border-radius:5px;letter-spacing:.08em">${esc(couponObj.code)}</b> to save <b>${inr(couponObj.discount_rs)} (${couponObj.discount_pct}% OFF)</b> on your next order.</p>` +
        `<p style="margin:0;font-size:12px;color:#166534">Valid for 30 days · <a href="${esc(storeUrl)}/coupons" style="color:#15803d;font-weight:700;text-decoration:underline">Apply in Coupons →</a></p>` +
      '</td></tr>' +
    '</table>'
  ) : (noteStr ? `<p style="margin:0 0 16px 0;padding:10px 14px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;font-size:13px;color:#15803d;font-weight:600">${esc(noteStr)}</p>` : '');

  const bodyHtml =
    `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#2c2a27">Hi <b>${esc(first)}</b>, thank you for your order! We have received your payment and scheduled your parcel for priority quality check &amp; dispatch.</p>` +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#faf8f4;border:1px solid #e7e1d6;border-radius:10px;margin:0 0 18px 0">' +
      '<tr><td style="padding:14px 18px">' +
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:13px;line-height:1.75">' +
          `<tr><td style="color:#6b665d;width:42%">Order Number</td><td align="right" style="font-weight:700;color:#111111">${esc(order.order_no)}</td></tr>` +
          `<tr><td style="color:#6b665d">Customer Name</td><td align="right" style="font-weight:600;color:#111111">${esc(customerName)}</td></tr>` +
          `<tr><td style="color:#6b665d">Order Placed On</td><td align="right" style="color:#111111">${esc(placedAt)}</td></tr>` +
          `<tr><td style="color:#6b665d">Payment Method</td><td align="right" style="color:#111111">${esc(payMethod)}${order.provider_payment_id ? ` · <span style="font-family:monospace;font-size:11.5px">${esc(order.provider_payment_id)}</span>` : ''}</td></tr>` +
          `<tr><td style="color:#6b665d">Payment Status</td><td align="right">${badgePill('Paid & Confirmed', 'ok')}</td></tr>` +
        '</table>' +
      '</td></tr>' +
    '</table>' +
    trackingCard +
    '<p style="margin:0 0 8px 0;font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#8c6d2f">Items Ordered</p>' +
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 14px 0">${itemRows}</table>` +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:13px;line-height:1.8;margin:0 0 18px 0;border-bottom:1px solid #e7e1d6;padding-bottom:12px">' +
      `<tr><td style="color:#6b665d">Subtotal</td><td align="right" style="color:#111111">${inr(subtotal)}</td></tr>` +
      (flatOff > 0 ? `<tr><td style="color:#15803d">Flat Bag Discount</td><td align="right" style="color:#15803d;font-weight:600">− ${inr(flatOff)}</td></tr>` : '') +
      (cpnOff > 0 ? `<tr><td style="color:#15803d">Coupon Discount (${esc(order.coupon || 'REWARD')})</td><td align="right" style="color:#15803d;font-weight:600">− ${inr(cpnOff)}</td></tr>` : '') +
      `<tr><td style="color:#6b665d">Shipping</td><td align="right" style="color:#111111">${shipping > 0 ? inr(shipping) : 'Free'}</td></tr>` +
      `<tr><td style="padding-top:6px;font-size:15px;font-weight:700;color:#111111">Total Paid</td><td align="right" style="padding-top:6px;font-size:16px;font-weight:700;color:#111111">${inr(totalPaid)}</td></tr>` +
    '</table>' +
    (shipLine ? (
      '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#faf8f4;border:1px solid #e7e1d6;border-radius:10px;margin:0 0 18px 0">' +
        '<tr><td style="padding:14px 18px;font-size:13px;line-height:1.6;color:#44403c">' +
          '<p style="margin:0 0 4px 0;font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#8c6d2f">Shipping Address</p>' +
          `<b>${esc(ship.name || customerName)}</b><br>${esc(shipLine)}${ship.phone ? `<br>Phone: ${esc(ship.phone)}` : ''}${ship.gstin ? `<br>Invoice GSTIN: <b>${esc(ship.gstin)}</b>` : ''}` +
        '</td></tr>' +
      '</table>'
    ) : '') +
    rewardCard +
    '<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:4px 0 18px 0"><tr>' +
      `<td style="padding-right:10px"><a href="${esc(orderLink)}" style="display:inline-block;padding:12px 22px;background:#111111;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600">Track Order →</a></td>` +
      `<td><a href="${esc(pdfLink)}" style="display:inline-block;padding:12px 18px;background:#f4efe6;color:#111111;border:1px solid #d8cfb8;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600">Download PDF Receipt</a></td>` +
    '</tr></table>';

  return shell({
    eyebrow: `ORDER CONFIRMED · ${order.order_no || ''}`,
    headline: `Thank you, ${first} — your order is placed`,
    preheader: `Order ${order.order_no || ''} confirmed (${inr(totalPaid)})${trk ? ' · Track ID ' + trk.shipmentId : ''}`,
    bodyHtml,
    storeUrl,
  });
}

/**
 * Dynamic HTML Order Status Update Email (shipped / delivered / cancelled).
 */
function orderStatusHtml({ order = {}, user = {}, tracking = null, status = '', refunded = false, storeUrl } = {}) {
  const safeStore = defaultStoreUrl({ storeUrl });
  const trk = tracking || (order.order_no ? trackingSvc.build(order) : null);
  const ship = order.ship_to || {};
  const customerName = resolveName(user.name || ship.name, user.email);
  const first = firstWord(customerName);
  const st = String(status || order.status || '').toLowerCase();
  const labelMap = {
    shipped: ['Dispatched & In Transit', 'info', `Great news ${first}! Your order ${order.order_no} has been dispatched with ${trk ? trk.partner : 'our courier partner'}.`],
    delivered: ['Order Delivered', 'ok', `Hi ${first}, your order ${order.order_no} has been delivered. We hope you love your pieces!`],
    cancelled: ['Order Cancelled', 'warn', `Hi ${first}, your order ${order.order_no} has been cancelled.${refunded ? ' A full refund has been initiated to your original payment method (typically settles within 5–7 business days).' : ''}`],
  };
  const [title, tone, msg] = labelMap[st] || [`Order ${st}`, 'dark', `Your order ${order.order_no} status is now ${st}.`];
  const orderLink = `${safeStore}/orders/${encodeURIComponent(order.order_no || '')}`;

  const bodyHtml =
    `<p style="margin:0 0 16px 0;font-size:14.5px;line-height:1.65;color:#44403c">${esc(msg)}</p>` +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#faf8f4;border:1px solid #e7e1d6;border-radius:10px;margin:0 0 20px 0">' +
      '<tr><td style="padding:14px 18px">' +
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:13px;line-height:1.75">' +
          `<tr><td style="color:#6b665d;width:42%">Order Number</td><td align="right" style="font-weight:700;color:#111111">${esc(order.order_no)}</td></tr>` +
          `<tr><td style="color:#6b665d">Status</td><td align="right">${badgePill(st || 'updated', tone)}</td></tr>` +
          (trk && st !== 'cancelled' ? `<tr><td style="color:#6b665d">Track ID (AWB)</td><td align="right" style="font-weight:700;color:#111111">${esc(trk.shipmentId)}</td></tr>` : '') +
          (trk && st !== 'cancelled' ? `<tr><td style="color:#6b665d">Courier Partner</td><td align="right" style="color:#111111">${esc(trk.partner)}</td></tr>` : '') +
          (trk && st === 'shipped' ? `<tr><td style="color:#6b665d">Expected Delivery</td><td align="right" style="font-weight:600;color:#111111">${esc(fmtDate(trk.expectedDelivery))}</td></tr>` : '') +
        '</table>' +
      '</td></tr>' +
    '</table>' +
    `<p style="margin:0 0 16px 0"><a href="${esc(orderLink)}" style="display:inline-block;padding:12px 22px;background:#111111;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600">${st === 'cancelled' ? 'View Order Details →' : 'Track Live Shipment →'}</a></p>`;

  return shell({
    eyebrow: `SHIPMENT UPDATE · ${order.order_no || ''}`,
    headline: title,
    preheader: `${order.order_no || ''} — ${title}`,
    bodyHtml,
    storeUrl: safeStore,
  });
}

function alertHtml(title, msg, opts = {}) {
  const storeUrl = defaultStoreUrl(opts);
  const bodyHtml =
    `<p style="margin:0 0 18px 0;font-size:14.5px;line-height:1.65;color:#44403c">${esc(msg)}</p>` +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#faf8f4;border:1px solid #e7e1d6;border-radius:10px;margin:0 0 18px 0">' +
      '<tr><td style="padding:12px 16px;font-size:12.5px;color:#6b665d">' +
        `Sent on ${esc(fmtDateTime(new Date()))} via EternalHouse Transactional Mail` +
      '</td></tr>' +
    '</table>' +
    `<p style="margin:0 0 12px 0"><a href="${esc(storeUrl)}" style="display:inline-block;padding:11px 20px;background:#111111;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600">Visit EternalHouse →</a></p>`;
  return shell({
    eyebrow: 'ETERNALHOUSE NOTIFICATION',
    headline: title,
    preheader: msg,
    bodyHtml,
    storeUrl,
  });
}

function renderOtpDigits(code) {
  const digits = String(code || '').replace(/\D/g, '').slice(0, 6).split('');
  const cells = digits.map((digit) => (
    '<td style="padding:0 5px">' +
      '<div style="width:44px;height:54px;line-height:54px;text-align:center;background:#111111;color:#ffffff;font-family:\'SFMono-Regular\',Consolas,\'Liberation Mono\',Menlo,monospace;font-size:24px;font-weight:800;border-radius:10px;border:1px solid #c9a45c">' +
        esc(digit) +
      '</div>' +
    '</td>'
  )).join('');

  return (
    '<table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin:0 auto">' +
      `<tr>${cells}</tr>` +
    '</table>'
  );
}

/**
 * Dynamic HTML 6-Digit Password Change / Reset OTP Email.
 */
function passwordOtpHtml({ user = {}, otp = '000000', expiresMinutes = 10, requestedAt, storeUrl } = {}) {
  const safeStore = defaultStoreUrl({ storeUrl });
  const email = user.email || '';
  const customerName = resolveName(user.name, email);
  const first = firstWord(customerName);
  const code = String(otp || '').replace(/\D/g, '').padStart(6, '0').slice(0, 6);
  const sentAt = fmtDateTime(requestedAt || new Date());
  const resetLink = `${safeStore}/login?mode=reset${email ? '&email=' + encodeURIComponent(email) : ''}`;

  const bodyHtml =
    `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.65;color:#2c2a27">Hi <b>${esc(first)}</b>,</p>` +
    '<p style="margin:0 0 20px 0;font-size:14.5px;line-height:1.65;color:#44403c">' +
      'Use the 6-digit verification code below to verify your identity and set a new password for your <b>EternalHouse</b> account.' +
    '</p>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#faf8f4;border:1.5px solid #c9a45c;border-radius:12px;margin:0 0 22px 0">' +
      '<tr><td align="center" style="padding:22px 18px">' +
        '<p style="margin:0 0 14px 0;font-size:10.5px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:#8c6d2f">Your 6-Digit Verification OTP</p>' +
        renderOtpDigits(code) +
        `<p style="margin:14px 0 0 0;font-size:12px;color:#6b665d">Code: <b style="color:#111111;letter-spacing:.12em">${esc(code)}</b> &nbsp;·&nbsp; Expires in <b>${esc(expiresMinutes)} minutes</b></p>` +
      '</td></tr>' +
    '</table>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#faf8f4;border:1px solid #e7e1d6;border-radius:10px;margin:0 0 20px 0">' +
      '<tr><td style="padding:14px 18px">' +
        '<p style="margin:0 0 8px 0;font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#8c6d2f">Verification Request Details</p>' +
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:13px;line-height:1.8">' +
          `<tr><td style="color:#6b665d;width:40%">Account Holder</td><td align="right" style="font-weight:600;color:#111111">${esc(customerName)}</td></tr>` +
          (email ? `<tr><td style="color:#6b665d">Email Address</td><td align="right" style="font-weight:600;color:#111111">${esc(email)}</td></tr>` : '') +
          `<tr><td style="color:#6b665d">Requested On</td><td align="right" style="color:#111111">${esc(sentAt)}</td></tr>` +
          `<tr><td style="color:#6b665d">Validity Window</td><td align="right">${badgePill(`${expiresMinutes} Min One-Time Code`, 'gold')}</td></tr>` +
        '</table>' +
      '</td></tr>' +
    '</table>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 22px 0">' +
      '<tr><td style="padding:12px 14px;border-left:3px solid #111111;background:#f8f7f5">' +
        '<p style="margin:0 0 4px 0;font-size:13px;font-weight:700;color:#111111">Security Notice</p>' +
        '<p style="margin:0;font-size:12.5px;line-height:1.6;color:#57534e">' +
          'Never share this 6-digit OTP with anyone. If you did not request a password change, you can safely ignore this email — your password will remain unchanged.' +
        '</p>' +
      '</td></tr>' +
    '</table>' +
    `<p style="margin:4px 0 18px 0"><a href="${esc(resetLink)}" style="display:inline-block;padding:12px 22px;background:#111111;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600">Enter OTP &amp; Change Password →</a></p>`;

  return shell({
    eyebrow: 'ACCOUNT SECURITY · PASSWORD VERIFICATION',
    headline: `Your 6-digit code: ${code}`,
    preheader: `Use OTP ${code} within ${expiresMinutes} minutes to change your EternalHouse password.`,
    bodyHtml,
    storeUrl: safeStore,
  });
}

/**
 * Dynamic HTML Order Dispatch & Confirmation Email (scheduled ~10–20 min after order placement).
 */
function orderDispatchConfirmHtml({ user = {}, order = {}, items = [], tracking = null, storeUrl } = {}) {
  const safeStore = defaultStoreUrl({ storeUrl });
  const ship = order.ship_to || {};
  const customerName = resolveName(user.name || ship.name, user.email);
  const first = firstWord(customerName);
  const trk = tracking || (order.order_no ? trackingSvc.build(order) : null);
  const orderLink = `${safeStore}/orders/${encodeURIComponent(order.order_no || '')}`;
  const pdfLink = `${safeStore}/orders/${encodeURIComponent(order.order_no || '')}/receipt.pdf`;
  const shipLine = [ship.line1, ship.city, ship.state, ship.pin].filter(Boolean).join(', ');
  const itemSummary = (items || []).slice(0, 8).map((i) => (
    '<tr>' +
      `<td style="padding:9px 0;border-bottom:1px solid #eeeae2;font-size:13px;color:#111111"><b>${esc(i.name)}</b> <span style="color:#78716c">× ${Number(i.qty || 1)}</span></td>` +
      `<td align="right" style="padding:9px 0;border-bottom:1px solid #eeeae2;font-size:13px;font-weight:700;color:#111111">${inr(Number(i.price_inr || 0) * Number(i.qty || 1))}</td>` +
    '</tr>'
  )).join('');

  const bodyHtml =
    `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.65;color:#2c2a27">Hi <b>${esc(first)}</b>, your order <b>${esc(order.order_no || '')}</b> has passed quality verification at our Mumbai hub and is locked in for dispatch confirmation.</p>` +
    (trk ? (
      '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#141311;color:#ffffff;border-radius:10px;margin:0 0 20px 0">' +
        '<tr><td style="padding:18px 20px">' +
          '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">' +
            '<tr>' +
              '<td>' +
                '<p style="margin:0 0 4px 0;font-size:10px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:#c9a45c">Dispatch &amp; Tracking Assigned</p>' +
                `<p style="margin:0;font-size:18px;font-weight:700;letter-spacing:.04em;color:#ffffff">${esc(trk.shipmentId)}</p>` +
              '</td>' +
              `<td align="right" valign="top">${badgePill('Ready for Dispatch', 'gold')}</td>` +
            '</tr>' +
          '</table>' +
          '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:12px;border-top:1px solid rgba(255,255,255,0.14);padding-top:10px;font-size:12.5px;line-height:1.75;color:#e7e5e4">' +
            `<tr><td style="color:#a8a29e;width:44%">Courier Partner</td><td align="right" style="font-weight:600;color:#ffffff">${esc(trk.partner)}</td></tr>` +
            `<tr><td style="color:#a8a29e">Forward Reference</td><td align="right" style="font-weight:600;color:#ffffff">${esc(trk.forwardId)}</td></tr>` +
            `<tr><td style="color:#a8a29e">Dispatch Window</td><td align="right" style="color:#ffffff">Within 24h (Mon–Sat, excl. Sun &amp; Holidays)</td></tr>` +
            `<tr><td style="color:#a8a29e">Origin → Destination</td><td align="right" style="color:#ffffff">${esc(trk.originHub)} → ${esc(trk.destinationCity)}</td></tr>` +
            `<tr><td style="color:#a8a29e">Delivery Estimate</td><td align="right" style="font-weight:700;color:#ecd69b">7–10 working days (${trk.totalDays}-day live tracking)</td></tr>` +
          '</table>' +
        '</td></tr>' +
      '</table>'
    ) : '') +
    (itemSummary ? (
      '<p style="margin:0 0 8px 0;font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#8c6d2f">Confirmed Dispatch Manifest</p>' +
      `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 18px 0">${itemSummary}</table>`
    ) : '') +
    (shipLine ? (
      '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#faf8f4;border:1px solid #e7e1d6;border-radius:10px;margin:0 0 18px 0">' +
        '<tr><td style="padding:14px 18px;font-size:13px;line-height:1.65;color:#44403c">' +
          '<p style="margin:0 0 4px 0;font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#8c6d2f">Destination &amp; Changes</p>' +
          `<b>${esc(ship.name || customerName)}</b> · ${esc(shipLine)}<br>` +
          '<span style="font-size:12px;color:#78716c">Free cancellation and address updates are accepted strictly before handover to the courier; once dispatched, orders follow our return policy.</span>' +
        '</td></tr>' +
      '</table>'
    ) : '') +
    '<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:4px 0 18px 0"><tr>' +
      `<td style="padding-right:10px"><a href="${esc(orderLink)}" style="display:inline-block;padding:12px 22px;background:#111111;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600">Track Live Order →</a></td>` +
      `<td><a href="${esc(pdfLink)}" style="display:inline-block;padding:12px 18px;background:#f4efe6;color:#111111;border:1px solid #d8cfb8;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600">Download GST Receipt</a></td>` +
    '</tr></table>';

  return shell({
    eyebrow: `DISPATCH CONFIRMATION · ${order.order_no || ''}`,
    headline: `Confirmed for dispatch, ${first}`,
    preheader: `Order ${order.order_no || ''} quality-checked & ready for dispatch${trk ? ' · AWB ' + trk.shipmentId : ''}.`,
    bodyHtml,
    storeUrl: safeStore,
  });
}

/**
 * Dynamic HTML Out for Delivery Alert Email.
 * Intentionally omits any fixed calendar delivery date; timing varies uniquely per user/order (9–15 days window).
 */
function outForDeliveryHtml({ user = {}, order = {}, tracking = null, storeUrl } = {}) {
  const safeStore = defaultStoreUrl({ storeUrl });
  const ship = order.ship_to || {};
  const customerName = resolveName(user.name || ship.name, user.email);
  const first = firstWord(customerName);
  const trk = tracking || (order.order_no ? trackingSvc.build(order) : null);
  const orderLink = `${safeStore}/orders/${encodeURIComponent(order.order_no || '')}`;
  const destLabel = [ship.city, ship.state, ship.pin].filter(Boolean).join(', ') || (trk ? trk.destinationCity : 'your delivery address');
  const expTime = (trk && trk.expectedDeliveryTime) || 'Around 4:30 PM IST (Before 7–8 PM)';

  const bodyHtml =
    `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.65;color:#2c2a27">Great news <b>${esc(first)}</b>! Your EternalHouse parcel <b>${esc(order.order_no || '')}</b> has reached your local hub and is now <b>Out for Delivery</b> with <b>${esc(trk ? trk.partner : 'Delhivery')}</b>.</p>` +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#141311;color:#ffffff;border-radius:12px;margin:0 0 18px 0">' +
      '<tr><td style="padding:18px 20px">' +
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">' +
          '<tr>' +
            '<td>' +
              '<p style="margin:0 0 4px 0;font-size:10px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:#c9a45c">Out for Delivery Notification</p>' +
              `<p style="margin:0;font-size:18px;font-weight:700;letter-spacing:.04em;color:#ffffff">${esc(trk ? trk.shipmentId : (order.order_no || ''))}</p>` +
            '</td>' +
            `<td align="right" valign="top">${badgePill('Out for Delivery', 'ok')}</td>` +
          '</tr>' +
        '</table>' +
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:12px;border-top:1px solid rgba(255,255,255,0.14);padding-top:10px;font-size:12.5px;line-height:1.8;color:#e7e5e4">' +
          `<tr><td style="color:#a8a29e;width:44%">Order Number</td><td align="right" style="font-weight:700;color:#ffffff">${esc(order.order_no || '')}</td></tr>` +
          (trk ? `<tr><td style="color:#a8a29e">Courier Partner</td><td align="right" style="font-weight:600;color:#ffffff">${esc(trk.partner)}</td></tr>` : '') +
          (trk ? `<tr><td style="color:#a8a29e">Forward Ref ID</td><td align="right" style="color:#ffffff">${esc(trk.forwardId)}</td></tr>` : '') +
          `<tr><td style="color:#a8a29e">Destination Area</td><td align="right" style="color:#ffffff">${esc(destLabel)}</td></tr>` +
          `<tr><td style="color:#a8a29e">Expected Delivery Time</td><td align="right" style="font-weight:700;color:#ecd69b">${esc(expTime)}</td></tr>` +
        '</table>' +
      '</td></tr>' +
    '</table>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;margin:0 0 16px 0">' +
      '<tr><td style="padding:13px 16px;font-size:12.5px;line-height:1.65;color:#78350f">' +
        `<b style="display:block;margin-bottom:3px;text-transform:uppercase;font-size:10.5px;letter-spacing:.12em;color:#92400e">Estimated Delivery Time Notice (Not an Exact Time)</b>` +
        `Your expected delivery time (${esc(expTime)}) is an <b>approximate estimate only — not an exact delivery time</b>. Customers <b>cannot manually reschedule</b> the delivery time.` +
      '</td></tr>' +
    '</table>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#faf8f4;border:1px solid #e7e1d6;border-radius:10px;margin:0 0 20px 0">' +
      '<tr><td style="padding:14px 18px;font-size:13px;line-height:1.65;color:#44403c">' +
        '<p style="margin:0 0 6px 0;font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#8c6d2f">Delivery &amp; Auto-Reattempt Guide</p>' +
        '• Please keep your registered phone active so our courier executive can reach you.<br>' +
        '• If missed, delivery is <b>automatically rescheduled randomly the next day before 7–8 PM</b> (up to Day 4) before returning to our Mumbai hub (RTO).<br>' +
        '• Prepaid RTO returns are refunded minus <b>₹99</b> return freight charges.' +
      '</td></tr>' +
    '</table>' +
    `<p style="margin:4px 0 18px 0"><a href="${esc(orderLink)}" style="display:inline-block;padding:12px 24px;background:#111111;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600">Track Live Order →</a></p>`;

  return shell({
    eyebrow: `OUT FOR DELIVERY · ${order.order_no || ''}`,
    headline: `Your order is out for delivery, ${first}`,
    preheader: `Order ${order.order_no || ''} is out for delivery · Expected ${expTime} (estimate only, not an exact time).`,
    bodyHtml,
    storeUrl: safeStore,
  });
}

/**
 * Delhivery Delivery Reattempt Email (Days 1–4 after Out for Delivery, sent between 9 AM and 2 PM IST).
 */
function deliveryAttemptHtml({ user = {}, order = {}, tracking = null, attemptNo = 1, expectedTime, storeUrl } = {}) {
  const safeStore = defaultStoreUrl({ storeUrl });
  const ship = order.ship_to || {};
  const customerName = resolveName(user.name || ship.name, user.email);
  const trk = tracking || (order.order_no ? trackingSvc.build(order) : null);
  const orderLink = `${safeStore}/orders/${encodeURIComponent(order.order_no || '')}`;
  const attempt = Math.max(1, Math.min(4, Number(attemptNo) || 1));
  const nextSlot = expectedTime || (trk && trk.nextAttemptTime) || (trk && trk.expectedDeliveryTime) || 'Around 5:15 PM IST (Before 7–8 PM)';

  const statusCopy =
    `Hi ${customerName}, Delhivery tried delivering your order today and couldn't reach you. ` +
    `Your next delivery attempt has been automatically scheduled for tomorrow at a random time before 7–8 PM (${nextSlot}). ` +
    `Please keep your phone switched on and reachable.`;

  const bodyHtml =
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#fffbeb;border:1px solid #fde68a;border-radius:12px;margin:0 0 18px 0">' +
      '<tr><td style="padding:18px 20px">' +
        `<p style="margin:0 0 8px 0;font-size:10.5px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#92400e">Delhivery Delivery Attempt ${attempt} of 4</p>` +
        `<p style="margin:0;font-size:14.5px;line-height:1.7;color:#1c1917">${esc(statusCopy)}</p>` +
      '</td></tr>' +
    '</table>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#141311;color:#ffffff;border-radius:10px;margin:0 0 18px 0">' +
      '<tr><td style="padding:16px 20px">' +
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:12.5px;line-height:1.8;color:#e7e5e4">' +
          `<tr><td style="color:#a8a29e;width:44%">Order Number</td><td align="right" style="font-weight:700;color:#ffffff">${esc(order.order_no || '')}</td></tr>` +
          (trk ? `<tr><td style="color:#a8a29e">AWB / Track ID</td><td align="right" style="font-weight:700;color:#ffffff">${esc(trk.shipmentId)}</td></tr>` : '') +
          '<tr><td style="color:#a8a29e">Track Status</td><td align="right" style="font-weight:700;color:#fde68a">Attempt to Delivery</td></tr>' +
          `<tr><td style="color:#a8a29e">Expected Delivery Time</td><td align="right" style="font-weight:700;color:#ffffff">${esc(nextSlot)}</td></tr>` +
          '<tr><td style="color:#a8a29e">Customer Reschedule</td><td align="right" style="color:#fca5a5">Not available (Auto-scheduled)</td></tr>' +
        '</table>' +
      '</td></tr>' +
    '</table>' +
    `<p style="margin:0 0 12px 0;font-size:12.5px;line-height:1.65;color:#57534e"><b>Estimated time note:</b> The expected time shown above is an approximate estimate only (not an exact time). Delivery times are assigned automatically before 7–8 PM and cannot be manually rescheduled.</p>` +
    `<p style="margin:0 0 16px 0;font-size:12.5px;line-height:1.65;color:#57534e">${attempt >= 4 ? '<b>Final Notice:</b> This completes Day 4 of Delhivery reattempts. If unreached, the parcel will be marked <i>Failed to Deliver (User did not pick up the phone)</i> and returned to Mumbai (RTO).' : 'Automatic next-day reattempt notifications continue up to Day 4 until delivered.'}</p>` +
    `<p style="margin:4px 0 18px 0"><a href="${esc(orderLink)}" style="display:inline-block;padding:12px 24px;background:#111111;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600">Track Live Order →</a></p>`;

  return shell({
    eyebrow: `DELHIVERY REATTEMPT · ATTEMPT ${attempt}/4`,
    headline: `Delhivery couldn't reach you today`,
    preheader: `Hi ${customerName}, Delhivery tried today — automatic next-day attempt expected ${nextSlot} (estimate only, not exact).`,
    bodyHtml,
    storeUrl: safeStore,
  });
}

/**
 * DPDP Act, 2023 Privacy Policy & Data Rights Desk Confirmation Email (for live mailbox testing at eternalhouse66@gmail.com).
 */
function privacyNoticeTestHtml({ user = {}, storeUrl } = {}) {
  const safeStore = defaultStoreUrl({ storeUrl });
  const recipient = user.email || 'eternalhouse66@gmail.com';
  const policiesUrl = `${safeStore}/policies`;
  const rows = [
    ['Collected', 'Name, email, shipping address, order history. Optional: GSTIN for invoices.'],
    ['Purpose', 'Fulfilling orders, delivery, support, refunds, and (with consent) offers on email.'],
    ['Shared with', 'Payment gateway, courier, and our invoicing tool only to the extent needed to fulfil the order.'],
    ['Retention', '3 years for order records, as required for tax and disputes. Marketing consent can be withdrawn any time.'],
    ['Privacy Pledge', 'Never sold. No third-party ad trackers beyond the Meta pixel.'],
    ['Your Rights', 'Access, correction, erasure, consent withdrawal. Write to eternalhouse66@gmail.com.'],
    ['Cookies', 'Cart and session only, plus the Meta pixel.'],
    ['Children', 'Not directed at under-18s; orders by guardians.'],
  ].map(([k, v]) =>
    `<tr><td valign="top" style="padding:9px 10px 9px 0;border-bottom:1px solid #eeeae2;font-weight:700;color:#111111;width:30%;font-size:12.5px">${esc(k)}</td>` +
    `<td valign="top" style="padding:9px 0;border-bottom:1px solid #eeeae2;color:#44403c;font-size:12.5px;line-height:1.6">${esc(v)}</td></tr>`
  ).join('');

  const bodyHtml =
    `<p style="margin:0 0 14px 0;font-size:14.5px;line-height:1.65;color:#2c2a27">This is a verified live test from the <b>EternalHouse Privacy &amp; DPDP Act, 2023 Compliance Desk</b> confirming that <b>${esc(recipient)}</b> receives privacy rights requests (access, correction, erasure, and consent withdrawal).</p>` +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#faf8f4;border:1px solid #e7e1d6;border-radius:10px;margin:0 0 18px 0">' +
      `<tr><td style="padding:14px 18px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">${rows}</table></td></tr>` +
    '</table>' +
    `<p style="margin:4px 0 18px 0"><a href="${esc(policiesUrl)}" style="display:inline-block;padding:12px 24px;background:#111111;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600">View Published Privacy Policy →</a></p>`;

  return shell({
    eyebrow: 'PRIVACY POLICY · DPDP ACT, 2023',
    headline: 'DPDP Act, 2023 Privacy Notice & Mailbox Test',
    preheader: 'Verified test confirming DPDP Act, 2023 privacy notices & grievance contact eternalhouse66@gmail.com.',
    bodyHtml,
    storeUrl: safeStore,
  });
}

module.exports = {
  welcomeHtml, orderReceiptHtml, orderStatusHtml, alertHtml, passwordOtpHtml,
  orderDispatchConfirmHtml, outForDeliveryHtml, deliveryAttemptHtml, privacyNoticeTestHtml,
};
