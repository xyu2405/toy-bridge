import test from 'node:test';
import assert from 'node:assert/strict';
import { SafeRoomController } from '../src/cloud-safety.js';

function fakeRoomClient({ stopSent = true, stopThrows = false } = {}) {
  const calls = [];
  return {
    calls,
    checkRoom: async (roomId) => {
      calls.push(['check', roomId]);
      return { transportReachable: true, roomConfirmed: true, responseCodes: [1013] };
    },
    sendChannel: async (roomId, channel, command) => {
      calls.push(['send', roomId, channel, command]);
      return { commandSent: true, deviceConfirmed: false, responseCodes: [] };
    },
    stopAll: async (roomId, options) => {
      calls.push(['stop', roomId, options]);
      if (stopThrows) throw new Error('network down');
      return { stopSent, deviceConfirmed: false, attempts: [{ sent: stopSent }] };
    },
  };
}

test('actuation is locked by default', async () => {
  const controller = new SafeRoomController({ roomClient: fakeRoomClient() });
  await controller.startSession({ roomId: '123456789', confirmed: true });
  await assert.rejects(() => controller.testPulse({ channel: 'thrust' }), /Actuation is locked/);
  await controller.endSession();
});

test('explicit confirmation is required', async () => {
  const controller = new SafeRoomController({ roomClient: fakeRoomClient() });
  await assert.rejects(() => controller.startSession({ roomId: '123456789', confirmed: false }), /confirmation/);
});

test('first-test pulse is clamped to 20 percent and 2 seconds', async () => {
  const roomClient = fakeRoomClient();
  const controller = new SafeRoomController({
    roomClient,
    actuationEnabled: true,
    allowedChannels: ['thrust'],
  });
  await controller.startSession({ roomId: '123456789', confirmed: true });
  const result = await controller.testPulse({ channel: 'thrust', intensityPercent: 99, durationMs: 5 });
  assert.equal(result.intensityPercent, 20);
  assert.equal(result.durationMs, 100);
  assert.equal(result.stopSent, true);
  assert.deepEqual(roomClient.calls.find((call) => call[0] === 'send').slice(0, 3), [
    'send', '123456789', 'thrust',
  ]);
  await controller.endSession();
});

test('continuous mode gets an automatic command lease stop', async () => {
  const roomClient = fakeRoomClient();
  const controller = new SafeRoomController({
    roomClient,
    actuationEnabled: true,
    allowedChannels: ['suction'],
    commandLeaseMs: 100,
  });
  await controller.startSession({ roomId: '123456789', confirmed: true });
  const result = await controller.setMode({ channel: 'suction', mode: 3, level: 2 });
  assert.equal(result.accepted, true);
  await delay(180);
  assert.equal(controller.status().motionState, 'stopped');
  assert.match(controller.status().lastAction, /command_lease_expired/);
  await controller.endSession();
});

test('failed stop reports unknown state and asks for physical stop', async () => {
  const controller = new SafeRoomController({ roomClient: fakeRoomClient({ stopSent: false }) });
  await controller.startSession({ roomId: '123456789', confirmed: true });
  const result = await controller.stop('不要');
  assert.equal(result.stopSent, false);
  assert.equal(result.requiresPhysicalStop, true);
  assert.equal(controller.status().motionState, 'unknown');
  await controller.endSession();
});

test('a failed safety pre-stop prevents the pulse command', async () => {
  const roomClient = fakeRoomClient({ stopSent: false });
  const controller = new SafeRoomController({
    roomClient,
    actuationEnabled: true,
    allowedChannels: ['vibration'],
  });
  await controller.startSession({ roomId: '123456789', confirmed: true });
  await assert.rejects(
    () => controller.testPulse({ channel: 'vibration', intensityPercent: 20, durationMs: 100 }),
    /Safety pre-stop was not sent/,
  );
  assert.equal(roomClient.calls.some((call) => call[0] === 'send'), false);
  await controller.endSession();
});

test('ending a session clears authorization even when the network stop throws', async () => {
  const controller = new SafeRoomController({ roomClient: fakeRoomClient({ stopThrows: true }) });
  await controller.startSession({ roomId: '123456789', confirmed: true });
  const result = await controller.endSession('test');
  assert.equal(result.ended, true);
  assert.equal(result.stopSent, false);
  assert.equal(result.requiresPhysicalStop, true);
  assert.equal(controller.status().sessionAuthorized, false);
});

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
