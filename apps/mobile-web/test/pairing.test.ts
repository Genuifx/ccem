import { afterEach, expect, it, vi } from 'vitest';
import { pairWithOffer } from '../src/lib/pairing';

const offer = {
  relayOrigin: 'https://relay.invalid', hostId: 'host', hostLabel: 'desktop',
  hostPublicKey: 'unused', inviteToken: 'fixture', pairingCode: '000000',
  expiresAt: Date.now() + 60_000,
};

// Use the actual client. Only replace the transport and clock.
function openPairing() {
  vi.useFakeTimers();
  const socket = { close: vi.fn(), onclose: (_event: { code: number }) => {} };
  vi.stubGlobal('WebSocket', class {
    constructor() { return socket; }
  });
  return { socket, result: pairWithOffer(offer, 'phone') };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('a silent pairing socket times out and releases the client', async () => {
  const { socket, result } = openPairing();
  const timeout = expect(result).rejects.toThrow('TIMEOUT');
  vi.advanceTimersByTime(19_999);
  expect(socket.close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  await timeout;
  expect(socket.close).toHaveBeenCalledTimes(1);
});

it('an early relay close reports its code and cancels the pairing deadline', async () => {
  const { socket, result } = openPairing();
  socket.onclose({ code: 4401 });
  await expect(result).rejects.toThrow('CLOSED_4401');
  vi.advanceTimersByTime(20_000);
  expect(socket.close).not.toHaveBeenCalled();
});
