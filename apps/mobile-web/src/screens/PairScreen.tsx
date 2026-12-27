import { useCallback, useState } from 'react';
import { parsePairingLink, type PairingOffer } from '@ccem/relay-protocol';
import QrCodeIcon from '@hugeicons/core-free-icons/QrCodeIcon';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Icon } from '../components/Icon';
import { QrScanner } from '../components/QrScanner';
import { t } from '../lib/i18n';
import { defaultDeviceLabel, pairWithOffer } from '../lib/pairing';
import type { HostRecord } from '../lib/storage';

export function PairScreen({ offer: initialOffer, error, onPaired }: { offer: PairingOffer | null; error: string | null; onPaired: (host: HostRecord) => void }) {
  const [offer, setOffer] = useState(initialOffer);
  const [label, setLabel] = useState(defaultDeviceLabel);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [link, setLink] = useState('');
  const [failure, setFailure] = useState<string | null>(error ? t('pairInvalid') : null);

  const takeLink = useCallback((text: string) => {
    setScanning(false);
    try {
      setOffer(parsePairingLink(text.trim()));
      setFailure(null);
      setPasting(false);
    } catch {
      setFailure(t('pairInvalid'));
    }
  }, []);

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
        <div className="w-full max-w-sm space-y-3">
          <p className="text-sm text-muted-foreground">{t('pairHint')}</p>
          <Button className="w-full" onClick={() => setScanning(true)} data-testid="pair-scan">{t('pairScan')}</Button>
          {pasting ? (
            <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); takeLink(link); }}>
              <Input autoFocus value={link} onChange={(event) => setLink(event.target.value)} placeholder={t('pairPastePlaceholder')} data-testid="pair-link" />
              <Button type="submit" variant="outline" disabled={!link.trim()}>{t('pairConfirm')}</Button>
            </form>
          ) : (
            <Button variant="ghost" className="w-full" onClick={() => setPasting(true)} data-testid="pair-paste">{t('pairPaste')}</Button>
          )}
        </div>
      )}
      {failure ? <p className="max-w-sm text-sm text-destructive" data-testid="pair-error">{failure}</p> : null}
      {scanning ? <QrScanner onResult={takeLink} onCancel={() => setScanning(false)} /> : null}
    </div>
  );
}
