// Additional tests for rules not fully covered by the provided suite.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, slotAt } from './helpers/server.js';

let app;
before(async () => { app = await startServer('2026-12-17T10:00:00+05:30'); });
after(async () => { await app.close(); });

const hold = (slotId, phone = '9000012345', name = 'Arjun') => app.post('/api/holds', { slotId, phone, name });

test('health check answers with the documented response', async () => {
  const res = await app.get('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
});

test('phone rule accepts +91, 12-digit 91 and leading-zero forms', async () => {
  for (const [phone, slot] of [
    ['+91 90000 11111', 'VN-C1-2026-12-17-18'],
    ['91 90000 22222', 'VN-C1-2026-12-17-19'],
    ['090000-33333', 'VN-C1-2026-12-17-20'],
  ]) {
    assert.equal((await hold(slot, phone)).status, 201, phone);
  }
});

test('notice rule allows a hold exactly 60 minutes before the slot', async () => {
  const res = await hold('VN-C1-2026-12-17-11');
  assert.equal(res.status, 201);
});

test('venue rule opens Vijay Nagar 23:00 on Friday but not Thursday', async () => {
  const friday = await app.get('/api/slots?pitch=VN-C1&date=2026-12-18');
  const thursday = await app.get('/api/slots?pitch=VN-C1&date=2026-12-17');
  assert.ok(slotAt(friday.body, '23:00'));
  assert.equal(slotAt(thursday.body, '23:00'), undefined);
});

test('expired holds no longer count toward the two-hold phone limit', async () => {
  assert.equal((await hold('VN-C1-2026-12-18-18', '8111111111')).status, 201);
  assert.equal((await hold('VN-C1-2026-12-18-19', '8111111111')).status, 201);
  app.setNow('2026-12-17T10:10:00+05:30');
  const third = await hold('VN-C1-2026-12-18-20', '8111111111');
  assert.equal(third.status, 201);
});

test('release rule allows releasing the same hold twice', async () => {
  const created = await hold('VN-C1-2026-12-18-18', '8222222222');
  assert.equal(created.status, 201);
  assert.equal((await app.del(`/api/holds/${created.body.holdId}`)).status, 204);
  assert.equal((await app.del(`/api/holds/${created.body.holdId}`)).status, 204);
});

test('special-date rule adds the surcharge to Christmas weekday prices', async () => {
  const res = await app.get('/api/slots?pitch=RAU-F1&date=2026-12-25');
  assert.equal(slotAt(res.body, '18:00').pricePaise, 180000);
});
