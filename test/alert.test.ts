import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, REMIND_MS } from '../src/alert.ts';

test('no problems, no previous problems: silent', () => assert.equal(decide([], [], 0, 1e9), 'none'));
test('new problem: alert', () => assert.equal(decide([], ['sync_stale'], 0, 1e9), 'changed'));
test('cleared problem: all-clear alert', () => assert.equal(decide(['sync_stale'], [], 0, 1e9), 'changed'));
test('set grows: alert', () => assert.equal(decide(['a'], ['a', 'b'], 0, 1e9), 'changed'));
test('same problem inside 6 h: silent', () => assert.equal(decide(['a'], ['a'], 1e9 - 1000, 1e9), 'none'));
test('same problem after 6 h: reminder', () => assert.equal(decide(['a'], ['a'], 1e9 - REMIND_MS, 1e9), 'remind'));
