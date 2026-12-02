'use strict';
// Deterministic per-user & per-order shipment tracking.
// Assigns a distinct out-for-delivery schedule and delivery window between 9 and 15 days per user & order.
const crypto = require('crypto');

const STAGES = [
  'Order Confirmed',
  'Quality Checked & Packed',
  'Dispatched from Hub',
  'In Transit',
  'Out for Delivery',
  'Delivered',
];
const HEADLINE = [
  'Order confirmed',
  'Quality checked & packed',
  'Dispatched from Mumbai hub',
  'In transit to your city',
  'Out for delivery',
  'Delivered',
];
const PARTNERS = ['Blue Dart Express', 'Delhivery Surface', 'Ekart Logistics', 'Xpressbees Priority', 'Shadowfax Air'];
const HUBS = [
  'Bhandup West Mumbai Hub (400078)',
  'Mumbai Bhiwandi Mother Hub',
  'Navi Mumbai Fulfilment Center',
  'Andheri East Air Dispatch Hub',
];
const DAY = 864e5;

function build(order, now = Date.now()) {
  const userSeed = order.user_id || (order.ship_to && (order.ship_to.phone || order.ship_to.pin)) || '';
  const h = crypto.createHash('sha256').update(`eh-track:${order.order_no || ''}:${userSeed}`).digest();
  const start = new Date(order.paid_at || order.created_at || Date.now());
  start.setUTCHours(9, 0, 0, 0);

  // Per-user deterministic delivery window strictly between 9 and 15 days
  const totalDays = 9 + (h[0] % 7); // 9..15 days inclusive

  // Dispatch within 24h Mon-Sat (if Day 1 falls on Sunday UTC day 0, dispatch shifts to Day 2 Monday)
  const day1Week = new Date(start.getTime() + DAY).getUTCDay();
  const packed = 0; // Packed within ~15 mins of confirmation (Order Dispatch & Confirmation window)
  const dispatched = day1Week === 0 ? 2 : 1;
  const transit = Math.max(dispatched + 3, Math.floor(totalDays * 0.56));
  const outForDelivery = Math.max(9, Math.min(totalDays, totalDays === 9 ? 9 : totalDays - (1 + (h[4] % 2))));
  const deliveredDay = Math.max(9, Math.min(15, Math.max(totalDays, outForDelivery)));

  const offsets = [0, packed, dispatched, transit, outForDelivery, deliveredDay];
  const dates = offsets.map((d, idx) => {
    const extraMs = idx === 1 ? (10 + (h[1] % 11)) * 60000 : ((h[(idx + 3) % 16] % 9) * 3600000);
    return new Date(start.getTime() + d * DAY + extraMs);
  });

  let done = dates.map((d) => d.getTime() <= now);
  if (order.status === 'delivered') done = done.map(() => true);
  else if (order.status === 'shipped') done = done.map((v, i) => v || i <= 2);
  else if (order.status === 'processing') done = done.map((v, i) => v || i <= 1);
  else if (order.status === 'paid') done = done.map((v, i) => v || i === 0);

  const doneCount = Math.max(1, done.filter(Boolean).length);
  const shipCity = (order.ship_to && order.ship_to.city) ? order.ship_to.city : 'Destination City';
  const originHub = HUBS[h[9] % HUBS.length];
  const notes = [
    'Seller verified item & generated GST invoice',
    'Security-sealed in archival garment packaging at Mumbai warehouse',
    `Dispatched Mon–Sat within 24h from ${originHub}`,
    `Reached ${shipCity} regional sortation hub`,
    `Out for delivery near ${(order.ship_to && order.ship_to.pin) || shipCity} (up to 3 delivery attempts)`,
    `Delivered cleanly at ${shipCity}`,
  ];
  const num = (n) => String(h.readUIntBE(4, 6) % 10 ** n).padStart(n, '0');

  return {
    simulated: true,
    partner: PARTNERS[h[10] % PARTNERS.length],
    forwardId: 'EH' + num(10),
    shipmentId: 'AWB' + num(11),
    totalDays: deliveredDay,
    dispatchDays: dispatched,
    outForDeliveryDay: outForDelivery,
    outForDeliveryDate: dates[4].toISOString(),
    originHub,
    destinationCity: shipCity,
    expectedDelivery: dates[5].toISOString(),
    headline: HEADLINE[Math.max(0, doneCount - 1)],
    delivered: done[5],
    stages: STAGES.map((label, i) => ({
      step: i + 1,
      label,
      note: notes[i],
      date: dates[i].toISOString(),
      done: done[i],
      current: doneCount - 1 === i,
    })),
  };
}

module.exports = { build };
