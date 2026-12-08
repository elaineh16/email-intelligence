import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { isFresh, MAX_SKEW_SECONDS, toLogItem, verifySignature } from '../src/webhook.ts';
import { normalize } from '../src/normalize.ts';

const KEY = 'test-signing-key';
const sign = (ts: string, token: string, key = KEY) => createHmac('sha256', key).update(ts + token).digest('hex');

test('valid signature passes', () => {
  assert.equal(verifySignature(KEY, '1700000000', 'abc123', sign('1700000000', 'abc123')), true);
});
test('wrong key, tampered token/timestamp, empty values and wrong length all fail', () => {
  const good = sign('1700000000', 'abc123');
  assert.equal(verifySignature('other-key', '1700000000', 'abc123', good), false);
  assert.equal(verifySignature(KEY, '1700000000', 'abc124', good), false);
  assert.equal(verifySignature(KEY, '1700000001', 'abc123', good), false);
  assert.equal(verifySignature(KEY, '1700000000', 'abc123', good.slice(0, -2)), false);
  assert.equal(verifySignature(KEY, '', 'abc123', good), false);
  assert.equal(verifySignature('', '1700000000', 'abc123', good), false);
});
test('replay window: fresh accepted, old and far-future rejected', () => {
  const now = 1_700_000_000_000;
  assert.equal(isFresh('1700000000', now), true);
  assert.equal(isFresh(String(1_700_000_000 - (MAX_SKEW_SECONDS - 1)), now), true);
  assert.equal(isFresh(String(1_700_000_000 - (MAX_SKEW_SECONDS + 1)), now), false);
  assert.equal(isFresh(String(1_700_000_000 + (MAX_SKEW_SECONDS + 1)), now), false);
  assert.equal(isFresh('not-a-number', now), false);
});

const sample = {
  id: 'Ase7i2zsRYeDXztHGENqRA', event: 'delivered', timestamp: 1_765_000_000.123, 'log-level': 'info',
  recipient: 'Someone@Yahoo.com', 'recipient-domain': 'yahoo.com', tags: ['player_marketing'],
  message: { headers: { 'message-id': '20261208040000.abc@mg.gamblinggala.com', from: 'A <a@mg.gamblinggala.com>', subject: 'Hi' } },
  'delivery-status': { code: 250, message: 'OK', 'mx-host': 'mx.yahoo.com' },
};
test('adapter + normalize map a delivered webhook event', () => {
  const { event, message } = normalize(toLogItem(sample));
  assert.equal(event.event_key, 'Ase7i2zsRYeDXztHGENqRA');
  assert.equal(event.event_type, 'delivered');
  assert.equal(event.recipient, 'someone@yahoo.com');
  assert.equal(event.sending_domain, 'mg.gamblinggala.com');
  assert.equal(event.smtp_code, 250);
  assert.equal(event.event_at, '2025-12-06 05:46:40.123');
  assert.equal(message?.message_id, '20261208040000.abc@mg.gamblinggala.com');
});
test('adapter derives domain from sender when message-id is absent, and fails loudly when impossible', () => {
  const noMid = { ...sample, message: { headers: {} }, envelope: { sender: 'x@mg.oddsoff.com' } };
  assert.equal(toLogItem(noMid).domain.name, 'mg.oddsoff.com');
  assert.throws(() => toLogItem({ ...sample, message: { headers: {} } }), /sending domain/);
  assert.throws(() => toLogItem({ ...sample, timestamp: 'x' }), /timestamp/);
  assert.throws(() => toLogItem(null), /event-data/);
});
