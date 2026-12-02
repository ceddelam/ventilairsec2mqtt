/**
 * The bridge comes back after a silent network drop between it and the broker (a real Mosquitto
 * in Docker, behind a relay that black-holes traffic). `npm run test:integration`; skipped when
 * Docker is not available, unless `REQUIRE_DOCKER=1` (CI).
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { after, before, describe, it } from 'node:test';
import { connectAsync, type MqttClient } from 'mqtt';
import { startApp, type RunningApp } from '../../src/bridge/app.ts';
import { loadOptions } from '../../src/bridge/config.ts';
import { createConsoleLogger } from '../../src/bridge/log.ts';
import { BlackholeProxy } from '../helpers/blackhole-proxy.ts';
import { tempDir } from '../helpers/fake-bridge.ts';
import { FakeStickServer, until } from '../helpers/fake-stick.ts';

const IMAGE = 'eclipse-mosquitto:2.1.2-alpine';
const run = promisify(execFile);
const STATE = 'ventilairsec2mqtt/bridge/state';

async function dockerAvailable(): Promise<boolean> {
  try {
    await run('docker', ['image', 'inspect', IMAGE], { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

const available = await dockerAvailable();
if (!available) {
  if (process.env.REQUIRE_DOCKER === '1') {
    throw new Error(`REQUIRE_DOCKER=1 but Docker or the ${IMAGE} image is unavailable`);
  }
  process.stdout.write(
    `# Docker or the ${IMAGE} image is unavailable: network drop test skipped\n`,
  );
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('network drop between the bridge and the broker', { skip: !available }, () => {
  let container = '';
  let dir = '';
  let proxy: BlackholeProxy | undefined;
  const stick = new FakeStickServer();
  let app: RunningApp | undefined;
  let observer: MqttClient | undefined;
  let state = '';
  const logs: string[] = [];

  before(async () => {
    const started = await run('docker', [
      'run',
      '--rm',
      '-d',
      '-p',
      '127.0.0.1::1883',
      IMAGE,
      'mosquitto',
      '-c',
      '/mosquitto-no-auth.conf',
    ]);
    container = started.stdout.trim();
    const port = await run('docker', ['port', container, '1883/tcp']);
    const brokerPort = Number(/:(\d+)\s*$/m.exec(port.stdout)?.[1]);
    assert.ok(brokerPort > 0);

    // The observer talks to the broker directly: it sees the bridge's last will.
    const deadline = Date.now() + 15_000;
    for (;;) {
      try {
        observer = await connectAsync({
          host: '127.0.0.1',
          port: brokerPort,
          reconnectPeriod: 0,
          connectTimeout: 2000,
        });
        break;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await sleep(200);
      }
    }
    observer.on('message', (topic, payload) => {
      if (topic === STATE) state = payload.toString();
    });
    await observer.subscribeAsync(STATE);

    proxy = new BlackholeProxy(brokerPort);
    await proxy.listen();
    await stick.listen();
    dir = await tempDir();
    const optionsPath = join(dir, 'options.json');
    await writeFile(
      optionsPath,
      JSON.stringify({
        serial_port: stick.url,
        vmi_id: '0400AA01',
        mqtt_host: '127.0.0.1',
        mqtt_port: proxy.port,
        log_level: 'debug',
        sync_clock: false,
      }),
    );
    const { options } = await loadOptions(optionsPath);
    app = await startApp({
      options,
      stateFile: join(dir, 'state.json'),
      logger: createConsoleLogger('debug', (line) => logs.push(line)),
      mqttReconnectPeriodMs: 300,
      // Short keepalive: the drop is noticed after about 1.5 s on both sides.
      mqttKeepaliveS: 1,
      mqttWatchdog: { forceAfterMs: 4000, reportEveryMs: 60_000 },
    });
    await until(() => state === 'online', 10_000);
  });

  after(async () => {
    await app?.stop();
    await observer?.endAsync();
    await proxy?.close();
    await stick.close();
    if (container !== '')
      await run('docker', ['stop', '-t', '1', container]).catch(() => undefined);
    if (dir !== '') await rm(dir, { recursive: true, force: true });
  });

  it('comes back within seconds after a drop where new connections are refused', async () => {
    proxy?.drop('refuse');
    await until(() => state === 'offline', 10_000); // the broker's last will
    await sleep(3000);
    proxy?.restore();
    const back = Date.now();
    await until(() => state === 'online', 5000);
    assert.ok(Date.now() - back < 5000);
    // The bridge logs the reconnection right after the broker relays its "online".
    await until(
      () => logs.some((line) => line.includes('Connected to the MQTT broker again after')),
      2000,
    );
  });

  it('forces a new connection when attempts hang, and comes back after the drop', async () => {
    proxy?.drop('hang');
    await until(() => state === 'offline', 10_000);
    await until(() => logs.some((line) => line.includes('forcing a new connection')), 10_000);
    proxy?.restore();
    await until(() => state === 'online', 10_000);
  });

  it('logged no error, only warnings, during the drops', () => {
    assert.deepEqual(
      logs.filter((line) => line.includes(' ERROR ')),
      [],
    );
  });
});
