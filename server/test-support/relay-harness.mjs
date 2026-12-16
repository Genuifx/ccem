import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import WebSocket from 'ws';
import { RelayDeviceClient, generateKeyPair } from '@ccem/relay-protocol';
import { createApp } from '../index.js';
import { createRelay } from '../relay/index.js';

export const OWNER_TOKEN = 'owner-token-for-tests-0123456789';

export const startRelay = async ({ dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccem-relay-')), limits = {}, port = 0, pushSend } = {}) => {
  const logs = [];
  const logger = (level, ip, message) => logs.push(`${level} ${ip} ${message}`);
  const app = createApp({ secret: 's_test', logger });
  const server = http.createServer(app);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const relay = createRelay({ ownerToken: OWNER_TOKEN, publicOrigin: origin, dataDir, logger, limits, pushSend });
  server.on('upgrade', (req, socket, head) => {
    if (!relay.handleUpgrade(req, socket, head)) socket.destroy();
  });
  const stop = async () => {
    relay.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  };
  return { origin, relay, server, dataDir, logs, stop };
};

export const deviceClient = (options) => new RelayDeviceClient({ WebSocket, deviceKey: generateKeyPair(), ...options });

export const waitForClose = (client) => new Promise((resolve) => {
  if (client.status === 'closed') return resolve(client.closeCode);
  const original = client.onStatus;
  client.onStatus = (status, detail) => {
    original(status, detail);
    if (status === 'closed') resolve(detail.code);
  };
});

export const pairDevice = async ({ relayEnv, host, label = 'Test Phone' }) => {
  const invite = await host.createInvite();
  const client = deviceClient({
    relayOrigin: relayEnv.origin,
    hostId: host.hostId,
    hostPublicKey: host.hostPublicKey,
    invite: { ...invite, label },
  }).connect();
  await client.ready();
  return client;
};

export const rawClient = (origin, headers = {}) => new WebSocket(`${origin.replace('http', 'ws')}/v1/client`, { headers });
