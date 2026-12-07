const saleAttemptStorageKey = 'lookcenter.saleAttempt';

export function querySnapshotDocuments(...snapshots) {
  return snapshots.flatMap(snapshot => snapshot.docs || []);
}

export function findDuplicateSubscriptionNames(snapshots, items) {
  const ids = new Map(items.filter(item => item.id && !item.isOnlineCard).map(item => [item.id, item.name]));
  const duplicates = [];

  for (const snapshot of querySnapshotDocuments(...snapshots)) {
    const data = snapshot.data();
    const candidates = [
      data.items,
      data.selectedSubscriptions,
      data.subscriptions,
      data.selectedItems
    ];
    const existing = candidates.find(value => Array.isArray(value) && value.length) ||
      candidates.find(Array.isArray) ||
      [];

    for (const item of existing) {
      if (!item || typeof item !== 'object') continue;
      const id = item.id || item.subscriptionId;
      if (ids.has(id)) duplicates.push(ids.get(id));
    }
  }

  return [...new Set(duplicates)];
}

export function existingSaleInvoices(snapshots, requestId) {
  const existing = snapshots.filter(snapshot => snapshot.exists());
  if (!existing.length) return null;

  if (existing.length !== snapshots.length ||
      existing.some(snapshot => snapshot.data().saleRequestId !== requestId)) {
    throw new Error('عملية الحفظ غير مكتملة أو مرتبطة بفاتورة مختلفة. راجع الفواتير قبل إعادة المحاولة.');
  }

  return existing.map(snapshot => snapshot.data());
}

export async function loadOrCreateSaleAttempt(fingerprint, { storage, createId }) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(fingerprint));
  const fingerprintHash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const storageKey = `${saleAttemptStorageKey}:${fingerprintHash}`;
  const stored = storage.getItem(storageKey);

  if (stored) {
    let attempt;
    try {
      attempt = JSON.parse(stored);
    } catch {
      throw new Error('تعذر استعادة محاولة الحفظ السابقة. لا تحذف البيانات قبل مراجعة الفواتير.');
    }
    if (attempt.fingerprintHash !== fingerprintHash) throw new Error('بيانات محاولة الحفظ غير متطابقة.');
    return attempt;
  }

  const attempt = { fingerprintHash, id: createId(), started: false };
  storage.setItem(storageKey, JSON.stringify(attempt));
  return attempt;
}

export function markSaleAttemptStarted(attempt, storage) {
  attempt.started = true;
  storage.setItem(`${saleAttemptStorageKey}:${attempt.fingerprintHash}`, JSON.stringify(attempt));
}

export function clearSaleAttempt(attempt, storage) {
  storage.removeItem(`${saleAttemptStorageKey}:${attempt.fingerprintHash}`);
}

export async function runIdempotentSaleTransaction({ db, runTransaction, invoiceRefs, requestId, writeNewSale }) {
  return runTransaction(db, async transaction => {
    const snapshots = await Promise.all(invoiceRefs.map(({ ref }) => transaction.get(ref)));
    const existing = existingSaleInvoices(snapshots, requestId);
    if (existing) return { invoices: existing, created: false };

    const invoices = await writeNewSale(transaction);
    return { invoices, created: true };
  });
}
