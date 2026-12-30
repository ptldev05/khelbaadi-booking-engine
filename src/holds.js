// Holds and bookings. booking-rules.md sections 3 to 6.
import { randomInt, randomUUID } from 'node:crypto';
import { ApiError } from './http.js';
import { normalisePhone } from './phone.js';
import { priceFor } from './pricing.js';
import { daysBetween, istParts, toIstIso } from './ist.js';
import { parseSlotId, slotExists, slotStartMs } from './slots.js';

const HOLD_MS = 10 * 60 * 1000;
const MIN_NOTICE_MS = 60 * 60 * 1000;
const MAX_DAYS_AHEAD = 14;
const MAX_ACTIVE_HOLDS = 2;

const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newBookingRef() {
  let ref = 'KB-';
  for (let i = 0; i < 6; i++) ref += REF_ALPHABET[randomInt(REF_ALPHABET.length)];
  return ref;
}

export async function createHold(db, body, now) {
  if (!body || typeof body !== 'object' || typeof body.slotId !== 'string') {
    throw new ApiError(400, 'INVALID_INPUT', 'slotId is required.');
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 2 || name.length > 40) {
    throw new ApiError(400, 'INVALID_INPUT', 'Please give a name of 2 to 40 characters.');
  }
  const phone = normalisePhone(body.phone);
  if (!phone) throw new ApiError(400, 'INVALID_PHONE', 'Please give a valid 10-digit Indian mobile number.');

  const slot = parseSlotId(body.slotId);
  if (!slot || !slotExists(slot)) throw new ApiError(404, 'NO_SUCH_SLOT', 'There is no such slot.');
  if (slotStartMs(slot.date, slot.hour) - now < MIN_NOTICE_MS) {
    throw new ApiError(422, 'TOO_SOON', 'Slots must be booked at least 60 minutes before they start.');
  }
  if (daysBetween(istParts(now).date, slot.date) > MAX_DAYS_AHEAD) {
    throw new ApiError(422, 'TOO_FAR', 'Slots can be booked up to 14 days ahead.');
  }

  // Price loading is the only asynchronous operation; do it before the claim transaction.
  const amountPaise = await priceFor(slot.pitch, slot.date, slot.hour);
  const id = randomUUID();
  const expiresAt = now + HOLD_MS;
  db.exec('BEGIN IMMEDIATE');
  try {
    // Remove stale claims but keep the hold's active status so later confirmation
    // correctly reports HOLD_EXPIRED rather than HOLD_RELEASED.
    db.prepare(`DELETE FROM slot_claims WHERE hold_id IN (
      SELECT id FROM holds WHERE status = 'active' AND expires_at <= ?
    )`).run(now);
    const active = db.prepare(`SELECT COUNT(*) AS n FROM holds WHERE phone = ? AND status = 'active' AND expires_at > ?`).get(phone, now).n;
    if (active >= MAX_ACTIVE_HOLDS) {
      throw new ApiError(409, 'HOLD_LIMIT', 'You already hold 2 slots. Confirm or release one first.');
    }
    const taken = db.prepare('SELECT hold_id FROM slot_claims WHERE slot_id = ?').get(slot.slotId);
    if (taken) throw new ApiError(409, 'SLOT_TAKEN', 'Someone else is holding or has booked this slot.');
    db.prepare(
      `INSERT INTO holds (id, slot_id, pitch_id, phone, name, amount_paise, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    ).run(id, slot.slotId, slot.pitch.id, phone, name, amountPaise, now, expiresAt);
    db.prepare('INSERT INTO slot_claims (slot_id, hold_id) VALUES (?, ?)').run(slot.slotId, id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    if (err instanceof ApiError) throw err;
    if (String(err?.message).includes('UNIQUE constraint failed')) {
      throw new ApiError(409, 'SLOT_TAKEN', 'Someone else is holding or has booked this slot.');
    }
    throw err;
  }
  return { holdId: id, slotId: slot.slotId, amountPaise, expiresAt: toIstIso(expiresAt) };
}

export function confirmHold(db, holdId, now) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const hold = db.prepare('SELECT * FROM holds WHERE id = ?').get(holdId);
    if (!hold) throw new ApiError(404, 'NO_SUCH_HOLD', 'There is no such hold.');
    // Expiry takes precedence over status so a hold expired at exactly 10:00 is HOLD_EXPIRED.
    if (hold.status === 'active' && now >= hold.expires_at) {
      throw new ApiError(410, 'HOLD_EXPIRED', 'This hold has expired. Please hold the slot again.');
    }
    if (hold.status === 'released') throw new ApiError(409, 'HOLD_RELEASED', 'This hold was released.');
    if (hold.status === 'confirmed') {
      const existing = db.prepare('SELECT ref, slot_id, amount_paise FROM bookings WHERE hold_id = ?').get(holdId);
      if (existing) {
        db.exec('COMMIT');
        return { bookingRef: existing.ref, slotId: existing.slot_id, amountPaise: existing.amount_paise };
      }
    }
    const ref = newBookingRef();
    db.prepare(`UPDATE holds SET status = 'confirmed' WHERE id = ?`).run(holdId);
    db.prepare('INSERT INTO bookings (ref, hold_id, slot_id, phone, amount_paise, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(ref, hold.id, hold.slot_id, hold.phone, hold.amount_paise, now);
    db.exec('COMMIT');
    return { bookingRef: ref, slotId: hold.slot_id, amountPaise: hold.amount_paise };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function releaseHold(db, holdId) {
  const hold = db.prepare('SELECT * FROM holds WHERE id = ?').get(holdId);
  if (!hold) throw new ApiError(404, 'NO_SUCH_HOLD', 'There is no such hold.');
  if (hold.status === 'confirmed') throw new ApiError(409, 'ALREADY_CONFIRMED', 'A confirmed booking cannot be released here.');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`UPDATE holds SET status = 'released' WHERE id = ?`).run(holdId);
    db.prepare('DELETE FROM slot_claims WHERE hold_id = ?').run(holdId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
