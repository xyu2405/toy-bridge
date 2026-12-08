import WebSocket from 'ws';

const JOIN_CODE = 1002;
const JOIN_CONFIRM_CODE = 1013;
const CONTROL_CODE = 1003;
const STOP_ALL_CODE = 1010;

export const CHANNELS = Object.freeze({
  pat: { stop: '85-7-0-0-0-0-0' },
  thrust: { stop: '85-8-0-0-0-0-0' },
  vibration: { stop: '85-3-0-0-0-0-0' },
  wave: { stop: '85-4-0-0-1-0-170' },
  suction: { stop: '85-9-0-0-0-0-0' },
});

const STOP_CONTENTS = Object.freeze([
  CHANNELS.pat.stop,
  CHANNELS.thrust.stop,
  CHANNELS.vibration.stop,
  CHANNELS.wave.stop,
  CHANNELS.suction.stop,
  '85-5-0-0-0-0-0',
]);

export class CloudRoomClient {
  constructor({ serverUrl, socketFactory = defaultSocketFactory }) {
    if (!serverUrl) throw new Error('SVAKOM_ROOM_WS_URL is required');
    this.serverUrl = serverUrl;
    this.socketFactory = socketFactory;
  }

  async checkRoom(roomId) {
    const result = await this.#exchange(roomId, []);
    return {
      transportReachable: true,
      roomConfirmed: result.responseCodes.length > 0,
      responseCodes: result.responseCodes,
    };
  }

  async sendChannel(roomId, channel, { mode = 1, level = 5 } = {}) {
    const content = channelCommand(channel, { mode, level });
    const result = await this.#exchange(roomId, [controlFrame(roomId, content)]);
    return {
      commandSent: result.framesSent === 1,
      deviceConfirmed: false,
      channel,
      responseCodes: result.responseCodes,
    };
  }

  async stopAll(roomId, { attempts = 3 } = {}) {
    const outcomes = [];
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const frames = [
          { code: STOP_ALL_CODE, roomId, content: JSON.stringify({ eventName: 'EVENT_REMOTE_STOP_ALL' }) },
          ...STOP_CONTENTS.map((content) => controlFrame(roomId, content)),
        ];
        const result = await this.#exchange(roomId, frames, { settleMs: 250 });
        outcomes.push({
          attempt,
          sent: result.framesSent === frames.length,
          deviceConfirmed: false,
          responseCodes: result.responseCodes,
        });
      } catch (error) {
        outcomes.push({ attempt, sent: false, deviceConfirmed: false, error: safeError(error) });
      }
      if (attempt < attempts) await delay(250 * attempt);
    }
    return {
      stopSent: outcomes.some((item) => item.sent),
      deviceConfirmed: false,
      attempts: outcomes,
    };
  }

  async #exchange(roomId, frames, { settleMs = 500 } = {}) {
    validateRoomId(roomId);
    const socket = this.socketFactory(this.serverUrl);
    const responseCodes = [];

    return await new Promise((resolve, reject) => {
      let finished = false;
      let framesSent = 0;
      const timeout = setTimeout(() => finish(new Error('Room server timeout')), 6_000);

      const finish = (error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        try { socket.close(); } catch { /* best effort */ }
        if (error) reject(error);
        else resolve({ responseCodes: [...new Set(responseCodes)], framesSent });
      };

      socket.on('error', (error) => finish(error));
      socket.on('message', (raw) => {
        try {
          const message = JSON.parse(raw.toString());
          if (Number.isInteger(message.code)) responseCodes.push(message.code);
        } catch { /* never expose raw server messages or room data */ }
      });
      socket.on('open', async () => {
        try {
          socket.send(JSON.stringify({ code: JOIN_CODE, roomId }));
          await delay(500);
          socket.send(JSON.stringify({ code: JOIN_CONFIRM_CODE }));
          await delay(300);
          for (const frame of frames) {
            socket.send(JSON.stringify(frame));
            framesSent += 1;
          }
          await delay(settleMs);
          finish();
        } catch (error) {
          finish(error);
        }
      });
    });
  }
}

export function channelCommand(channel, { mode = 1, level = 5 } = {}) {
  const normalizedMode = finiteInteger(mode, 1, 10, 'mode');
  const normalizedLevel = finiteInteger(level, 1, 10, 'level');
  switch (channel) {
    case 'pat':
      return `85-7-0-0-${Math.min(normalizedMode, 7)}-0-0`;
    case 'thrust':
      return `85-8-0-0-${Math.min(normalizedMode, 7)}-0-0`;
    case 'vibration':
      return `85-3-0-0-${normalizedMode}-${normalizedLevel}-0`;
    case 'wave': {
      const wireValue = Math.max(1, Math.round((normalizedLevel / 10) * 255));
      return `85-4-0-0-1-${wireValue}-170`;
    }
    case 'suction':
      return `85-9-0-0-${normalizedMode}-${normalizedLevel}-0`;
    default:
      throw new Error('Unsupported channel');
  }
}

function controlFrame(roomId, content) {
  return { code: CONTROL_CODE, isControl: true, roomId, content };
}

function defaultSocketFactory(url) {
  return new WebSocket(url, { handshakeTimeout: 5_000, maxPayload: 64 * 1024 });
}

function validateRoomId(roomId) {
  if (!/^\d{9}$/.test(String(roomId ?? ''))) throw new Error('room_id must be exactly 9 digits');
}

function finiteInteger(value, minimum, maximum, name) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return number;
}

function safeError(error) {
  return String(error?.message ?? error).slice(0, 160);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
