import test from 'node:test';
import assert from 'node:assert/strict';
import { channelCommand } from '../src/cloud-room.js';

test('pat and thrust modes are limited to seven device modes', () => {
  assert.equal(channelCommand('pat', { mode: 10, level: 9 }), '85-7-0-0-7-0-0');
  assert.equal(channelCommand('thrust', { mode: 3, level: 9 }), '85-8-0-0-3-0-0');
});

test('vibration and suction preserve mode and level', () => {
  assert.equal(channelCommand('vibration', { mode: 4, level: 6 }), '85-3-0-0-4-6-0');
  assert.equal(channelCommand('suction', { mode: 8, level: 2 }), '85-9-0-0-8-2-0');
});

test('wave maps level ten to the full 255 wire range', () => {
  assert.equal(channelCommand('wave', { mode: 1, level: 10 }), '85-4-0-0-1-255-170');
});

test('unknown channels and invalid values are rejected', () => {
  assert.throws(() => channelCommand('heat', { mode: 1, level: 1 }), /Unsupported/);
  assert.throws(() => channelCommand('suction', { mode: 0, level: 1 }), /mode/);
});
