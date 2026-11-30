'use strict';
// Deterministic Flipkart/Amazon-style shipment tracking per order_no.
// Assigns a deterministic random delivery window between 8 and 15 days after order placement.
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
  'Packed at Maison hub',
  'Dispatched to courier',
  'In transit to your city',
  'Out for delivery today',
  'Delivered',
];
const PARTNERS = ['Blue Dart Express', 'Delhivery Surface', 'Ekart Logistics', 'Xpressbees Priority', 'Shadowfax Air'];
const HUBS = ['Mumbai Bhiwandi Hub', 'Bengaluru Mother Hub', 'Delhi NCR Sortation', 'Hyderabad Fulfilment Center'];
const DAY = 864e5;

function build(order, now = Date.now()) {
  const h = crypto.createHash('sha256').update('eh-track:' + order.order_no).digest();
  const start = new Date(order.paid_at || order.created_at);
  start.setUTCHours(9, 0, 0, 0);

  // Guaranteed 8-14+ days (specifically 8..15 days)
  const totalDays = 8 + (h[0] % 8);
  const packed = 1 + (h[1] % 2);                       // day 1..2
  const dispatched = packed + 1 + (h[2] % 2);          // day 2..4
  const transit = Math.max(dispatched + 2, Math.floor(totalDays * 0.58));
  const outForDelivery = Math.max(transit + 1, totalDays - 1);
  const deliveredDay = Math.max(totalDays, outForDelivery + 1);
  const offsets = [0, packed, dispatched, transit, outForDelivery, deliveredDay];
  const dates = offsets.map((d) => new Date(start.getTime() + d * DAY + ((h[d % 8] % 9) * 3600000)));

  let done = dates.map((d) => d.getTime() <= now);
  if (order.status === 'delivered') done = done.map(() => true);
  else if (order.status === 'shipped') done = done.map((v, i) => v || i <= 3);
  else if (order.status === 'processing') done = done.map((v, i) => v || i <= 1);
  else if (order.status === 'paid') done = done.map((v, i) => v || i === 0);

  const doneCount = Math.max(1, done.filter(Boolean).length);
  const shipCity = (order.ship_to && order.ship_to.city) ? order.ship_to.city : 'Destination City';
  const originHub = HUBS[h[9] % HUBS.length];
  const notes = [
    'Seller verified item & generated GST invoice',
    'Security-sealed in archival garment packaging',
    `Handed over at ${originHub}`,
    `Reached ${shipCity} regional sortation hub`,
    `Delivery executive assigned near ${(order.ship_to && order.ship_to.pin) || shipCity}`,
    `Package handed over at ${shipCity}`,
  ];
  const num = (n) => String(h.readUIntBE(4, 6) % 10 ** n).padStart(n, '0');

  return {
    simulated: true,
    partner: PARTNERS[h[10] % PARTNERS.length],
    forwardId: 'EH' + num(10),
    shipmentId: 'AWB' + num(11),
    totalDays: deliveredDay,
    dispatchDays: packed,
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
