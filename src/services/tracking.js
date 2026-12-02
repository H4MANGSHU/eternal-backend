'use strict';
// Deterministic per-user & per-order shipment tracking.
// Assigns a distinct out-for-delivery schedule and delivery window between 9 and 15 days per user & order,
// shows estimated delivery time (before 7-8 PM, non-exact), disallows user rescheduling,
// transitions to "Attempt to Delivery" after Day 1 of OFD, and "Failed to Deliver" after Day 4 if undelivered.
const crypto = require('crypto');

const DAY = 864e5;
const PARTNERS = ['Delhivery Surface', 'Delhivery Express', 'Delhivery Air', 'Blue Dart Express', 'Xpressbees Priority'];
const HUBS = [
  'Bhandup West Mumbai Hub (400078)',
  'Mumbai Bhiwandi Mother Hub',
  'Navi Mumbai Fulfilment Center',
  'Andheri East Air Dispatch Hub',
];

function fmtIstTime(totalMins) {
  const m = Math.max(0, Math.min(1439, Math.round(totalMins)));
  const h24 = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, '0');
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return `${h12}:${mm} ${ampm} IST`;
}

function istMinutesToUtcMs(dayMidnightUtcMs, istMins) {
  return dayMidnightUtcMs + (istMins - 330) * 60000;
}

function computeDates(order) {
  const userSeed = order.user_id || (order.ship_to && (order.ship_to.phone || order.ship_to.pin)) || '';
  const h = crypto.createHash('sha256').update(`eh-track:${order.order_no || ''}:${userSeed}`).digest();
  const start = new Date(order.paid_at || order.created_at || Date.now());
  start.setUTCHours(9, 0, 0, 0);

  // Per-user deterministic delivery window strictly between 9 and 15 days
  const totalDays = 9 + (h[0] % 7); // 9..15 days inclusive

  // Dispatch within 24h Mon-Sat (if Day 1 falls on Sunday UTC day 0, dispatch shifts to Day 2 Monday)
  const day1Week = new Date(start.getTime() + DAY).getUTCDay();
  const packed = 0; // Packed within ~10-20 mins of confirmation
  const dispatched = day1Week === 0 ? 2 : 1;
  const transit = Math.max(dispatched + 3, Math.floor(totalDays * 0.56));
  const outForDelivery = Math.max(9, Math.min(totalDays, totalDays === 9 ? 9 : totalDays - (1 + (h[4] % 2))));
  const deliveredDay = Math.max(9, Math.min(15, Math.max(totalDays, outForDelivery)));

  // Expected arrival & auto-reattempt clock times randomized strictly before 7-8 PM IST (10:00 AM - 6:59 PM IST)
  const expectedMins = 10 * 60 + (((h[11] << 8) | h[12]) % 540);
  const attemptMins = [1, 2, 3, 4].map((k) => 10 * 60 + (((h[(11 + k) % 32] << 8) | h[(15 + k) % 32]) % 540));

  const offsets = [0, packed, dispatched, transit, outForDelivery, deliveredDay];
  const dates = offsets.map((d, idx) => {
    if (idx === 4 || idx === 5) {
      const baseMidnight = new Date(start.getTime() + d * DAY);
      baseMidnight.setUTCHours(0, 0, 0, 0);
      return new Date(istMinutesToUtcMs(baseMidnight.getTime(), expectedMins));
    }
    const extraMs = idx === 1 ? (10 + (h[1] % 11)) * 60000 : ((h[(idx + 3) % 16] % 9) * 3600000);
    return new Date(start.getTime() + d * DAY + extraMs);
  });
  return { h, dates, totalDays, dispatched, outForDelivery, deliveredDay, expectedMins, attemptMins };
}

function reattemptSchedule(order, randInt) {
  const { dates, attemptMins } = computeDates(order);
  const ofdBase = new Date(dates[4].getTime());
  ofdBase.setUTCHours(0, 0, 0, 0);
  // Schedule 4 daily attempts (Days 1..4 after Out for Delivery); each next-day delivery slot is randomly before 7-8 PM IST
  const list = [];
  for (let attemptNo = 1; attemptNo <= 4; attemptNo++) {
    const mins = typeof randInt === 'function' ? randInt(300) : crypto.randomInt(0, 300);
    const sendAt = new Date(ofdBase.getTime() + attemptNo * DAY + (3 * 60 + 30 + Math.max(0, Math.min(299, mins))) * 60000);
    const nextDaySlotMins = typeof randInt === 'function' ? 10 * 60 + (randInt(540) % 540) : attemptMins[attemptNo - 1];
    const nextAttemptAt = new Date(istMinutesToUtcMs(ofdBase.getTime() + (attemptNo + 1) * DAY, nextDaySlotMins));
    list.push({
      attemptNo,
      sendAt,
      nextAttemptAt,
      expectedTime: `Around ${fmtIstTime(nextDaySlotMins)} (Before 7–8 PM)`,
    });
  }
  return list;
}

function build(order, now = Date.now()) {
  const { h, dates, dispatched, outForDelivery, deliveredDay, expectedMins, attemptMins } = computeDates(order);
  const shipCity = (order.ship_to && order.ship_to.city) ? order.ship_to.city : 'Destination City';
  const shipPin = (order.ship_to && order.ship_to.pin) || shipCity;
  const originHub = HUBS[h[9] % HUBS.length];
  const expectedDeliveryTime = `Around ${fmtIstTime(expectedMins)} (Before 7–8 PM)`;
  const expectedTimeNote = 'Estimated delivery time only (before 7–8 PM) — not an exact delivery guarantee. Customers cannot manually reschedule delivery.';

  const labels = [
    'Order Confirmed',
    'Quality Checked & Packed',
    'Dispatched from Hub',
    'In Transit',
    'Out for Delivery',
    'Delivered',
  ];
  const notes = [
    'Seller verified item & generated GST invoice',
    'Security-sealed in archival garment packaging at Mumbai warehouse',
    `Dispatched Mon–Sat within 24h from ${originHub}`,
    `Reached ${shipCity} regional sortation hub`,
    `Delhivery out for delivery near ${shipPin} · Expected ${expectedDeliveryTime} (not an exact time)`,
    `Delivered cleanly at ${shipCity}`,
  ];
  const stageDates = dates.map((d) => d.toISOString());

  let done = dates.map((d, i) => (i <= 3 ? d.getTime() <= now : false));
  let headline = 'Order confirmed';
  let delivered = false;
  let failed = false;
  let failReason = '';
  let attemptState = 'pending';
  let attemptNumber = 0;
  let nextAttemptTime = '';

  if (order.status === 'delivered') {
    done = [true, true, true, true, true, true];
    headline = 'Delivered';
    delivered = true;
    attemptState = 'delivered';
  } else if (order.status === 'cancelled') {
    done = [done[0], false, false, false, false, false];
    headline = 'Order cancelled';
    attemptState = 'cancelled';
  } else if (now >= dates[4].getTime()) {
    const daysAfterOfd = Math.floor((now - dates[4].getTime()) / DAY);
    done = [true, true, true, true, daysAfterOfd < 4, false];
    if (daysAfterOfd >= 4) {
      done = [true, true, true, true, true, false];
      labels[4] = 'Attempt to Delivery';
      notes[4] = 'Delhivery completed 4 automatic daily reattempts (before 7–8 PM)';
      labels[5] = 'Failed to Deliver';
      notes[5] = 'Reason: User did not pick up the phone';
      stageDates[5] = new Date(dates[4].getTime() + 4 * DAY).toISOString();
      headline = 'Failed to deliver — User did not pick up the phone';
      failed = true;
      failReason = 'User did not pick up the phone';
      attemptState = 'failed';
      attemptNumber = 4;
    } else if (daysAfterOfd >= 1) {
      nextAttemptTime = `Around ${fmtIstTime(attemptMins[daysAfterOfd - 1])} (Before 7–8 PM)`;
      labels[4] = 'Attempt to Delivery';
      notes[4] = `Delhivery Attempt ${daysAfterOfd} of 4 — unreachable. Auto-rescheduled next day: ${nextAttemptTime} (not an exact time). Rescheduling unavailable.`;
      stageDates[4] = new Date(dates[4].getTime() + daysAfterOfd * DAY).toISOString();
      notes[5] = `Next automatic reattempt ${nextAttemptTime} (estimated, not exact)`;
      headline = 'Attempt to delivery';
      attemptState = 'reattempt';
      attemptNumber = daysAfterOfd;
    } else {
      headline = 'Out for delivery';
      attemptState = 'out_for_delivery';
      done[4] = true;
    }
  } else {
    if (order.status === 'shipped') done = done.map((v, i) => (i <= 3 ? v || i <= 2 : false));
    else if (order.status === 'processing') done = done.map((v, i) => (i <= 3 ? v || i <= 1 : false));
    else if (order.status === 'paid') done = done.map((v, i) => (i <= 3 ? v || i === 0 : false));

    const earlyHeadlines = [
      'Order confirmed',
      'Quality checked & packed',
      'Dispatched from Mumbai hub',
      'In transit to your city',
    ];
    const doneIdx = Math.max(0, Math.min(3, done.filter(Boolean).length - 1));
    headline = earlyHeadlines[doneIdx];
    attemptState = 'in_transit';
  }

  const currentIdx = failed
    ? 5
    : delivered
      ? 5
      : Math.max(0, done.filter(Boolean).length - 1);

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
    expectedDeliveryTime,
    expectedTimeNote,
    canReschedule: false,
    nextAttemptTime,
    headline,
    delivered,
    failed,
    failReason,
    attemptState,
    attemptNumber,
    stages: labels.map((label, i) => ({
      step: i + 1,
      label,
      note: notes[i],
      date: stageDates[i],
      done: done[i],
      failed: failed && i === 5,
      current: currentIdx === i,
    })),
  };
}

module.exports = { build, reattemptSchedule, fmtIstTime };
