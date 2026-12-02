/**
 * Watches the MQTT connection while it is down: logs one line per distinct error instead of one
 * per failed attempt, reports the outage every few minutes, and forces a brand new connection when
 * the broker stays unreachable, in case the client's own reconnection got stuck. The client keeps
 * retrying by itself in between (`reconnectPeriod`).
 */
import type { Logger } from '../logger.ts';
import { systemTimers, type TimerHandle, type Timers } from '../timers.ts';
import { errorMessage } from './log.ts';

/** The part of an mqtt.js client the watchdog uses. */
export interface WatchedMqttClient {
  on(event: 'connect' | 'offline', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  /** The current connection or connection attempt. */
  readonly stream?: { readonly destroyed: boolean; destroy(): unknown } | undefined;
  /** Starts a connection attempt now, with the same options, and re-arms the reconnection loop. */
  reconnect(): unknown;
}

/** Options of {@link MqttWatchdog}. */
export interface MqttWatchdogOptions {
  readonly client: WatchedMqttClient;
  readonly logger: Logger;
  readonly timers?: Timers;
  /** Forces a new connection when the broker has been unreachable this long (ms). Default 3 min. */
  readonly forceAfterMs?: number;
  /** Logs a summary this often while the broker is unreachable (ms). Default 5 min. */
  readonly reportEveryMs?: number;
}

const MINUTE = 60_000;

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

/** See the module comment. Call {@link MqttWatchdog.start} once the client is created. */
export class MqttWatchdog {
  readonly #client: WatchedMqttClient;
  readonly #logger: Logger;
  readonly #timers: Timers;
  readonly #forceAfterMs: number;
  readonly #reportEveryMs: number;
  #downSince: number | undefined;
  #lastError: string | undefined;
  readonly #loggedErrors = new Set<string>();
  #nextReportAt = 0;
  #lastForcedAt = 0;
  #timer: TimerHandle | undefined;
  #stopped = false;

  constructor(options: MqttWatchdogOptions) {
    this.#client = options.client;
    this.#logger = options.logger;
    this.#timers = options.timers ?? systemTimers;
    this.#forceAfterMs = options.forceAfterMs ?? 3 * MINUTE;
    this.#reportEveryMs = options.reportEveryMs ?? 5 * MINUTE;
  }

  /** True while the broker is unreachable. */
  get down(): boolean {
    return this.#downSince !== undefined;
  }

  start(): void {
    this.#client.on('connect', () => {
      this.#onConnect();
    });
    this.#client.on('offline', () => {
      this.#onOffline();
    });
    this.#client.on('error', (error) => {
      this.#onError(error);
    });
  }

  /** Stops watching (before the app closes the connection on purpose). */
  stop(): void {
    this.#stopped = true;
    this.#clearTimer();
  }

  #onConnect(): void {
    if (this.#downSince !== undefined && !this.#stopped) {
      this.#logger.info(
        `Connected to the MQTT broker again after ${duration(this.#timers.now() - this.#downSince)}`,
      );
    }
    this.#downSince = undefined;
    this.#lastError = undefined;
    this.#loggedErrors.clear();
    this.#clearTimer();
  }

  #onOffline(): void {
    if (this.#stopped || this.#downSince !== undefined) return;
    const now = this.#timers.now();
    this.#downSince = now;
    this.#nextReportAt = now + this.#reportEveryMs;
    this.#lastForcedAt = now;
    this.#logger.warn('MQTT broker unreachable, reconnecting');
    this.#schedule();
  }

  #onError(error: Error): void {
    const message = errorMessage(error);
    if (this.#downSince === undefined) {
      this.#logger.error(`MQTT: ${message}`);
      return;
    }
    this.#lastError = message;
    // While the broker is down every attempt fails the same way: log each kind of error once.
    if (this.#loggedErrors.has(message)) {
      this.#logger.debug(`MQTT: ${message}`);
    } else {
      this.#loggedErrors.add(message);
      this.#logger.warn(`MQTT: ${message}`);
    }
  }

  #schedule(): void {
    this.#clearTimer();
    const now = this.#timers.now();
    const next = Math.min(this.#nextReportAt, this.#lastForcedAt + this.#forceAfterMs);
    this.#timer = this.#timers.setTimeout(
      () => {
        this.#timer = undefined;
        this.#check();
      },
      Math.max(0, next - now),
    );
  }

  #check(): void {
    if (this.#stopped || this.#downSince === undefined) return;
    const now = this.#timers.now();
    const down = now - this.#downSince;
    const last = this.#lastError === undefined ? '' : ` (last error: ${this.#lastError})`;
    if (now >= this.#nextReportAt) {
      this.#logger.warn(`MQTT broker unreachable for ${duration(down)}${last}`);
      this.#nextReportAt = now + this.#reportEveryMs;
    }
    if (now - this.#lastForcedAt >= this.#forceAfterMs) {
      this.#lastForcedAt = now;
      this.#logger.warn(
        `MQTT broker still unreachable after ${duration(down)}: forcing a new connection`,
      );
      // Drop the attempt in progress: the client sees an ordinary close and runs its own
      // reconnection loop again. Not `end()`: mqtt.js waits for the close of a connection that
      // is already closed during an outage, and then never reconnects. Not `reconnect()` while a
      // stream is open: it would open a second one next to the hanging attempt.
      const stream = this.#client.stream;
      if (stream !== undefined && !stream.destroyed) stream.destroy();
      else this.#client.reconnect();
    }
    this.#schedule();
  }

  #clearTimer(): void {
    if (this.#timer !== undefined) this.#timers.clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
