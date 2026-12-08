import crypto from 'node:crypto';

export const SAFETY_LIMITS = Object.freeze({
  firstTestMaxIntensityPercent: 20,
  firstTestMaxPulseMs: 2_000,
  defaultCommandLeaseMs: 30_000,
  defaultSessionTtlMs: 30 * 60 * 1_000,
});

export class SafeRoomController {
  constructor({
    roomClient,
    actuationEnabled = false,
    allowedChannels = [],
    commandLeaseMs = SAFETY_LIMITS.defaultCommandLeaseMs,
    sessionTtlMs = SAFETY_LIMITS.defaultSessionTtlMs,
    now = () => Date.now(),
  }) {
    this.roomClient = roomClient;
    this.actuationEnabled = actuationEnabled;
    this.allowedChannels = new Set(allowedChannels);
    this.commandLeaseMs = boundedInteger(commandLeaseMs, 100, 120_000, 'commandLeaseMs');
    this.sessionTtlMs = boundedInteger(sessionTtlMs, 100, 24 * 60 * 60 * 1_000, 'sessionTtlMs');
    this.now = now;
    this.session = null;
    this.expiryTimer = null;
    this.leaseTimer = null;
    this.commandVersion = 0;
  }

  async startSession({ roomId, confirmed }) {
    if (confirmed !== true) throw new Error('Explicit session confirmation is required');
    if (this.session) await this.endSession('replaced');

    const check = await this.roomClient.checkRoom(roomId);
    const createdAt = this.now();
    const id = crypto.randomUUID();
    this.session = {
      id,
      roomId: String(roomId),
      createdAt,
      expiresAt: createdAt + this.sessionTtlMs,
      leaseExpiresAt: null,
      motionState: 'stopped',
      lastAction: 'session_started',
    };
    this.expiryTimer = setTimeout(() => {
      void this.#expireSession(id);
    }, this.sessionTtlMs);
    this.expiryTimer.unref?.();

    return {
      sessionId: id,
      expiresAt: this.session.expiresAt,
      transportReachable: check.transportReachable,
      roomConfirmed: check.roomConfirmed,
      responseCodes: check.responseCodes,
    };
  }

  async joinCheck() {
    const session = this.#requireSession();
    const check = await this.roomClient.checkRoom(session.roomId);
    if (this.session?.id === session.id) session.lastAction = 'join_check';
    return check;
  }

  async setMode({ channel, mode = 1, level = 5 }) {
    const session = this.#requireActuation(channel);
    const normalizedMode = boundedInteger(mode, 1, 10, 'mode');
    const normalizedLevel = boundedInteger(level, 1, 10, 'level');
    const effectiveMode = channel === 'pat' || channel === 'thrust'
      ? Math.min(normalizedMode, 7)
      : normalizedMode;

    this.#clearLeaseTimer();
    const version = ++this.commandVersion;
    const sent = await this.roomClient.sendChannel(session.roomId, channel, {
      mode: effectiveMode,
      level: normalizedLevel,
    });

    if (!sent.commandSent) {
      session.motionState = 'unknown';
      session.lastAction = `command_failed:${channel}`;
      throw new Error('Control command was not sent');
    }

    if (version !== this.commandVersion || this.session?.id !== session.id) {
      const stopSent = await this.#bestEffortRoomStop(session.roomId);
      return { accepted: false, interrupted: true, stopSent, requiresPhysicalStop: !stopSent };
    }

    session.motionState = 'moving';
    session.lastAction = `set:${channel}:m${effectiveMode}:l${normalizedLevel}`;
    session.leaseExpiresAt = this.now() + this.commandLeaseMs;
    this.leaseTimer = setTimeout(() => {
      if (this.commandVersion === version && this.session?.id === session.id) {
        void this.stop('command_lease_expired');
      }
    }, this.commandLeaseMs);
    this.leaseTimer.unref?.();

    return {
      accepted: true,
      continuous: true,
      requiresRenewalBefore: session.leaseExpiresAt,
      channel,
      mode: effectiveMode,
      level: normalizedLevel,
      commandSent: sent.commandSent,
      deviceConfirmed: false,
      responseCodes: sent.responseCodes,
    };
  }

  async testPulse({ channel, intensityPercent = 20, durationMs = 2_000 }) {
    const session = this.#requireActuation(channel);
    const intensity = boundedNumber(
      intensityPercent,
      1,
      SAFETY_LIMITS.firstTestMaxIntensityPercent,
      'intensity_percent',
    );
    const duration = boundedInteger(
      durationMs,
      100,
      SAFETY_LIMITS.firstTestMaxPulseMs,
      'duration_ms',
    );
    const { mode, level } = mapFirstTestIntensity(channel, intensity);

    const preStop = await this.stop('pre_pulse');
    if (!preStop.stopSent) {
      throw new Error('Safety pre-stop was not sent; use the physical power button');
    }
    if (this.session?.id !== session.id) throw new Error('Session ended before pulse');

    const version = ++this.commandVersion;
    const sent = await this.roomClient.sendChannel(session.roomId, channel, { mode, level });
    if (!sent.commandSent) {
      session.motionState = 'unknown';
      session.lastAction = `pulse_failed:${channel}`;
      throw new Error('Pulse command was not sent');
    }
    if (version !== this.commandVersion || this.session?.id !== session.id) {
      const stopSent = await this.#bestEffortRoomStop(session.roomId);
      return { accepted: false, interrupted: true, stopSent, requiresPhysicalStop: !stopSent };
    }

    session.motionState = 'moving';
    session.lastAction = `pulse:${channel}`;
    await delay(duration);
    const stopResult = await this.stop('pulse_timeout');

    return {
      accepted: true,
      completed: true,
      stopSent: stopResult.stopSent,
      deviceConfirmed: false,
      requiresPhysicalStop: !stopResult.stopSent,
      channel,
      intensityPercent: intensity,
      durationMs: duration,
      responseCodes: sent.responseCodes,
    };
  }

  async stop(reason = 'user_stop') {
    const session = this.session;
    if (!session) return { stopSent: false, safe: true, reason: 'no_active_session' };

    ++this.commandVersion;
    this.#clearLeaseTimer();
    session.leaseExpiresAt = null;
    session.motionState = 'stopping';
    session.lastAction = `stop_requested:${reason}`;

    try {
      const result = await this.roomClient.stopAll(session.roomId, { attempts: 3 });
      if (this.session?.id === session.id) {
        session.motionState = result.stopSent ? 'stopped' : 'unknown';
        session.lastAction = `${result.stopSent ? 'stop_sent' : 'stop_failed'}:${reason}`;
      }
      return {
        stopSent: result.stopSent,
        deviceConfirmed: false,
        requiresPhysicalStop: !result.stopSent,
        attempts: result.attempts.length,
      };
    } catch (error) {
      if (this.session?.id === session.id) {
        session.motionState = 'unknown';
        session.lastAction = `stop_failed:${reason}`;
      }
      return {
        stopSent: false,
        deviceConfirmed: false,
        requiresPhysicalStop: true,
        error: safeError(error),
      };
    }
  }

  async endSession(reason = 'user_end') {
    const session = this.session;
    if (!session) return { ended: false, safe: true };

    let stopResult;
    try {
      stopResult = await this.stop(reason);
    } finally {
      this.#clearSession(session.id);
    }
    return {
      ended: true,
      stopSent: Boolean(stopResult?.stopSent),
      deviceConfirmed: false,
      requiresPhysicalStop: !stopResult?.stopSent,
    };
  }

  status() {
    const active = Boolean(this.session && this.session.expiresAt > this.now());
    const motionState = active ? this.session.motionState : 'stopped';
    return {
      sessionAuthorized: active,
      sessionId: active ? this.session.id : null,
      expiresAt: active ? this.session.expiresAt : null,
      leaseExpiresAt: active ? this.session.leaseExpiresAt : null,
      motionState,
      moving: motionState === 'unknown' ? null : motionState === 'moving' || motionState === 'stopping',
      lastAction: active ? this.session.lastAction : null,
      actuationEnabled: this.actuationEnabled,
      allowedChannels: [...this.allowedChannels],
      safetyLimits: {
        ...SAFETY_LIMITS,
        commandLeaseMs: this.commandLeaseMs,
        sessionTtlMs: this.sessionTtlMs,
      },
    };
  }

  #requireSession() {
    if (!this.session || this.session.expiresAt <= this.now()) {
      throw new Error('No active explicitly authorized session');
    }
    return this.session;
  }

  #requireActuation(channel) {
    const session = this.#requireSession();
    if (!this.actuationEnabled) throw new Error('Actuation is locked');
    if (!this.allowedChannels.has(channel)) throw new Error('Channel is not enabled');
    return session;
  }

  async #expireSession(sessionId) {
    if (this.session?.id !== sessionId) return;
    await this.endSession('expired');
  }

  #clearSession(sessionId) {
    if (this.session?.id !== sessionId) return;
    ++this.commandVersion;
    clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    this.#clearLeaseTimer();
    this.session = null;
  }

  #clearLeaseTimer() {
    clearTimeout(this.leaseTimer);
    this.leaseTimer = null;
  }

  async #bestEffortRoomStop(roomId) {
    try {
      const result = await this.roomClient.stopAll(roomId, { attempts: 3 });
      return result.stopSent;
    } catch {
      return false;
    }
  }
}

function mapFirstTestIntensity(channel, percent) {
  if (channel === 'pat' || channel === 'thrust') {
    return { mode: Math.max(1, Math.ceil((percent / 100) * 7)), level: 1 };
  }
  return { mode: 1, level: Math.max(1, Math.ceil((percent / 100) * 10)) };
}

function boundedInteger(value, minimum, maximum, name) {
  const number = Number(value);
  if (!Number.isInteger(number)) throw new Error(`${name} must be an integer`);
  return Math.max(minimum, Math.min(maximum, number));
}

function boundedNumber(value, minimum, maximum, name) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${name} must be a finite number`);
  return Math.max(minimum, Math.min(maximum, number));
}

function safeError(error) {
  return String(error?.message ?? error).slice(0, 160);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
