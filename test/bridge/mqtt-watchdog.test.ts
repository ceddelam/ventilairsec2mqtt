import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { MqttWatchdog } from '../../src/bridge/mqtt-watchdog.ts';
import type { Logger } from '../../src/logger.ts';
import { FakeTimers } from '../helpers/fake-timers.ts';

const MIN = 60_000;

/** An mqtt.js-like client: events are emitted by the test; end/reconnect are recorded. */
class FakeClient extends EventEmitter {
  readonly calls: string[] = [];
  stream: { destroyed: boolean; destroy(): void } | undefined;

  /** Gives the client a connection attempt in progress (open stream). */
  attempt(): void {
    this.stream = {
      destroyed: false,
      destroy: () => {
        this.calls.push('destroy');
        if (this.stream) this.stream.destroyed = true;
      },
    };
  }

  reconnect(): void {
    this.calls.push('reconnect');
  }
}

function setup(options: { forceAfterMs?: number; reportEveryMs?: number } = {}) {
  const timers = new FakeTimers();
  const client = new FakeClient();
  const logs: string[] = [];
  const push = (level: string) => (message: string) => logs.push(`${level} ${message}`);
  const logger: Logger = {
    debug: push('debug'),
    info: push('info'),
    warn: push('warn'),
    error: push('error'),
  };
  const watchdog = new MqttWatchdog({ client, logger, timers, ...options });
  watchdog.start();
  return { timers, client, logs, watchdog };
}

describe('MqttWatchdog', () => {
  it('logs errors at error level while connected', () => {
    const { client, logs } = setup();
    client.emit('connect');
    client.emit('error', new Error('not authorised'));
    assert.deepEqual(logs, ['error MQTT: not authorised']);
  });

  it('logs each kind of error once while the broker is unreachable', () => {
    const { client, logs, watchdog } = setup();
    client.emit('connect');
    client.emit('offline');
    assert.equal(watchdog.down, true);
    client.emit('error', new Error('Keepalive timeout'));
    client.emit('error', new Error('connack timeout'));
    client.emit('error', new Error('connack timeout'));
    client.emit('error', new Error('connack timeout'));
    assert.deepEqual(logs, [
      'warn MQTT broker unreachable, reconnecting',
      'warn MQTT: Keepalive timeout',
      'warn MQTT: connack timeout',
      'debug MQTT: connack timeout',
      'debug MQTT: connack timeout',
    ]);
  });

  it('forces a new connection every 3 min while the broker stays unreachable', () => {
    const { client, timers, logs } = setup();
    client.emit('connect');
    client.emit('offline');
    client.emit('error', new Error('getaddrinfo EAI_AGAIN mqtt.example'));
    timers.advance(3 * MIN - 1);
    assert.deepEqual(client.calls, []);
    timers.advance(1);
    assert.deepEqual(client.calls, ['reconnect']);
    assert.ok(
      logs.includes('warn MQTT broker still unreachable after 3 min: forcing a new connection'),
    );
    timers.advance(3 * MIN);
    assert.deepEqual(client.calls, ['reconnect', 'reconnect']);
  });

  it('reports the outage every 5 min with the last error', () => {
    const { client, timers, logs } = setup();
    client.emit('connect');
    client.emit('offline');
    client.emit('error', new Error('connect EHOSTUNREACH 192.0.2.1:8883'));
    timers.advance(5 * MIN);
    assert.ok(
      logs.includes(
        'warn MQTT broker unreachable for 5 min (last error: connect EHOSTUNREACH 192.0.2.1:8883)',
      ),
    );
    timers.advance(5 * MIN);
    assert.ok(logs.some((line) => line.startsWith('warn MQTT broker unreachable for 10 min')));
  });

  it('logs the outage duration on reconnection and stops acting', () => {
    const { client, timers, logs, watchdog } = setup();
    client.emit('connect');
    client.emit('offline');
    timers.advance(42_000);
    client.emit('connect');
    assert.equal(watchdog.down, false);
    assert.equal(logs.at(-1), 'info Connected to the MQTT broker again after 42 s');
    assert.equal(timers.pending, 0);
    timers.advance(10 * MIN);
    assert.deepEqual(client.calls, []);
  });

  it('starts over after a reconnection: errors are logged again', () => {
    const { client, logs } = setup();
    client.emit('connect');
    client.emit('offline');
    client.emit('error', new Error('connack timeout'));
    client.emit('connect');
    client.emit('offline');
    client.emit('error', new Error('connack timeout'));
    assert.equal(logs.filter((line) => line === 'warn MQTT: connack timeout').length, 2);
  });

  it('ignores a second offline event during the same outage', () => {
    const { client, timers, logs } = setup();
    client.emit('connect');
    client.emit('offline');
    timers.advance(2 * MIN);
    client.emit('offline');
    timers.advance(1 * MIN);
    assert.deepEqual(client.calls, ['reconnect']);
    assert.equal(logs.filter((line) => line.endsWith('reconnecting')).length, 1);
  });

  it('does nothing once stopped (the app closes the connection on purpose)', () => {
    const { client, timers, logs, watchdog } = setup();
    client.emit('connect');
    watchdog.stop();
    client.emit('offline');
    timers.advance(10 * MIN);
    assert.deepEqual(client.calls, []);
    assert.deepEqual(logs, []);
  });

  it('drops a hanging attempt rather than opening a second connection', () => {
    const { client, timers } = setup();
    client.emit('connect');
    client.emit('offline');
    client.attempt();
    timers.advance(3 * MIN);
    assert.deepEqual(client.calls, ['destroy']);
    timers.advance(3 * MIN); // that stream is closed now: start an attempt
    assert.deepEqual(client.calls, ['destroy', 'reconnect']);
  });

  it('honours custom thresholds', () => {
    const { client, timers } = setup({ forceAfterMs: 5000, reportEveryMs: 60_000 });
    client.emit('connect');
    client.emit('offline');
    timers.advance(5000);
    assert.deepEqual(client.calls, ['reconnect']);
  });
});
