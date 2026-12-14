import { useState } from 'react';
import type { PairingOffer } from '@ccem/relay-protocol';
import { QrCodeIcon } from '@hugeicons/core-free-icons';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Icon } from '../components/Icon';
import { t } from '../lib/i18n';
import { defaultDeviceLabel, pairWithOffer } from '../lib/pairing';
import type { HostRecord } from '../lib/storage';

export function PairScreen({ offer, error, onPaired }: { offer: PairingOffer | null; error: string | null; onPaired: (host: HostRecord) => void }) {
  const [label, setLabel] = useState(defaultDeviceLabel);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(error ? t('pairInvalid') : null);

  const pair = async () => {
    if (!offer) return;
    setBusy(true);
    setFailure(null);
    try {
      onPaired(await pairWithOffer(offer, label.trim() || defaultDeviceLabel()));
    } catch (pairError) {
      setFailure(`${t('pairFailed')}: ${(pairError as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-5 px-6 py-10 text-center" data-testid="pair-screen">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <Icon icon={QrCodeIcon} size={28} />
      </div>
      <h1 className="text-xl font-semibold">{offer ? offer.hostLabel || t('pairTitle') : t('pairTitle')}</h1>
      {offer ? (
        <div className="w-full max-w-sm space-y-3 text-left">
          <label className="block text-xs text-muted-foreground" htmlFor="device-label">{t('pairDeviceName')}</label>
          <Input id="device-label" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={60} />
          <Button className="w-full" disabled={busy} onClick={() => void pair()} data-testid="pair-confirm">
            {busy ? t('pairing') : t('pairConfirm')}
          </Button>
        </div>
      ) : (
        <p className="max-w-sm text-sm text-muted-foreground">{t('pairHint')}</p>
      )}
      {failure ? <p className="max-w-sm text-sm text-destructive" data-testid="pair-error">{failure}</p> : null}
    </div>
  );
}
