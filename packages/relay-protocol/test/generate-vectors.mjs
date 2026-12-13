// Regenerates test-vectors/e2ee-v1.json from the TS implementation.
// The Rust host (relay_host::e2ee) independently recomputes every value.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  computeHostProof,
  createDeviceHello,
  deviceCompleteHandshake,
  generateKeyPair,
  hostAcceptHello,
  hostIdFromPublicKey,
  toBase64Url,
} from '../src/index.js';

const fill = (start) => Uint8Array.from({ length: 32 }, (_, i) => (start + i * 7) & 0xff);

export const buildVectors = () => {
  const hostStatic = generateKeyPair(fill(1));
  const deviceStatic = generateKeyPair(fill(2));
  const deviceEphemeral = generateKeyPair(fill(3));
  const hostEphemeral = generateKeyPair(fill(4));
  const deviceNonce = fill(5);
  const hostNonce = fill(6);
  const relayEphemeral = generateKeyPair(fill(7));
  const proofNonce = fill(8);
  const relayOrigin = 'https://relay.example.com';

  const { hello, pending } = createDeviceHello({ deviceStatic, deviceEphemeral, deviceNonce });
  const host = hostAcceptHello({ hostStatic, hello, hostEphemeral, hostNonce });
  const device = deviceCompleteHandshake({ pending, ready: host.ready, hostStaticPublic: hostStatic.publicKey });

  const deviceMessages = [
    { type: 'auth', mode: 'resume' },
    { jsonrpc: '2.0', id: 1, method: 'ccem.health' },
  ];
  const hostMessages = [{ type: 'auth-ok', hostLabel: '工作站', hostVersion: '2.123.0' }];
  const b64 = toBase64Url;
  return {
    description: 'CCEM relay E2EE v1 shared vectors. Keys are base64url without padding.',
    inputs: {
      hostStaticSecret: b64(hostStatic.secretKey),
      deviceStaticSecret: b64(deviceStatic.secretKey),
      deviceEphemeralSecret: b64(deviceEphemeral.secretKey),
      hostEphemeralSecret: b64(hostEphemeral.secretKey),
      deviceNonce: b64(deviceNonce),
      hostNonce: b64(hostNonce),
      relayEphemeralSecret: b64(relayEphemeral.secretKey),
      proofNonce: b64(proofNonce),
      relayOrigin,
    },
    expected: {
      hostStaticPublic: b64(hostStatic.publicKey),
      hostId: hostIdFromPublicKey(hostStatic.publicKey),
      relayEphemeralPublic: b64(relayEphemeral.publicKey),
      hello,
      ready: host.ready,
      transcriptHash: b64(host.channel.th),
      deviceToHostKey: b64(host.channel.receiveKey),
      hostToDeviceKey: b64(host.channel.sendKey),
      hostProof: computeHostProof({
        hostSecretKey: hostStatic.secretKey,
        relayEphemeralPublic: relayEphemeral.publicKey,
        nonce: proofNonce,
        relayOrigin,
      }),
      deviceToHost: deviceMessages.map((message) => ({ plaintext: JSON.stringify(message), sealed: device.seal(message) })),
      hostToDevice: hostMessages.map((message) => ({ plaintext: JSON.stringify(message), sealed: host.channel.seal(message) })),
    },
  };
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = new URL('../test-vectors/e2ee-v1.json', import.meta.url);
  fs.writeFileSync(target, `${JSON.stringify(buildVectors(), null, 2)}\n`);
  console.log(`wrote ${fileURLToPath(target)}`);
}
