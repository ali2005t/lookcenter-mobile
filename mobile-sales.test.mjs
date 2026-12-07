import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearSaleAttempt,
  existingSaleInvoices,
  findDuplicateSubscriptionNames,
  loadOrCreateSaleAttempt,
  markSaleAttemptStarted,
  runIdempotentSaleTransaction
} from './mobile-sales-helpers.mjs';

const querySnapshot = documents => ({ docs: documents });
const documentSnapshot = (data, exists = true) => ({ exists: () => exists, data: () => data });

test('duplicate detection reads query snapshot docs and supports historical invoice fields', () => {
  const snapshots = [
    querySnapshot([documentSnapshot({ items: [{ id: 'booklet-1' }] })]),
    querySnapshot([documentSnapshot({ selectedSubscriptions: [{ subscriptionId: 'course-2' }] })]),
    querySnapshot([documentSnapshot({ items: [], selectedSubscriptions: [{ id: 'course-2' }] })]),
    querySnapshot([documentSnapshot({ items: { malformed: true }, subscriptions: [{ id: 'booklet-1' }] })])
  ];

  assert.deepEqual(
    findDuplicateSubscriptionNames(snapshots, [
      { id: 'booklet-1', name: 'مذكرة الجبر' },
      { id: 'course-2', name: 'كورس الفيزياء' },
      { id: 'online-card', name: 'كارت', isOnlineCard: true }
    ]),
    ['مذكرة الجبر', 'كورس الفيزياء']
  );
});

test('existing sale invoices are recognized for a retry without creating another sale', () => {
  const saved = [documentSnapshot({ saleRequestId: 'request-1', num: 10 })];
  assert.deepEqual(existingSaleInvoices(saved, 'request-1'), [{ saleRequestId: 'request-1', num: 10 }]);
  assert.equal(existingSaleInvoices([documentSnapshot({}, false)], 'request-1'), null);
});

test('partial or unrelated invoice documents are not treated as a successful retry', () => {
  assert.throws(
    () => existingSaleInvoices([
      documentSnapshot({ saleRequestId: 'request-1' }),
      documentSnapshot({}, false)
    ], 'request-1'),
    /غير مكتملة/
  );
  assert.throws(
    () => existingSaleInvoices([documentSnapshot({ saleRequestId: 'other-request' })], 'request-1'),
    /فاتورة مختلفة/
  );
});

test('retry returns the saved invoice without charging or decrementing stock again', async () => {
  const documents = new Map();
  const writes = [];
  const invoiceRefs = [{ ref: { id: 'invoice-1' }, data: { saleRequestId: 'request-1', num: 10 } }];
  const transaction = {
    async get(ref) {
      return documentSnapshot(documents.get(ref.id) || {}, documents.has(ref.id));
    },
    set(ref, data) {
      documents.set(ref.id, data);
      writes.push(['invoice', ref.id]);
    },
    update(ref) {
      writes.push(['stock', ref.id]);
    }
  };
  const save = () => runIdempotentSaleTransaction({
    db: {},
    runTransaction: (_db, callback) => callback(transaction),
    invoiceRefs,
    requestId: 'request-1',
    writeNewSale: async tx => {
      tx.update({ id: 'card-1' }, { stock: 0 });
      for (const { ref, data } of invoiceRefs) tx.set(ref, data);
      return invoiceRefs.map(({ data }) => data);
    }
  });

  assert.deepEqual(await save(), { invoices: [invoiceRefs[0].data], created: true });
  assert.deepEqual(await save(), { invoices: [invoiceRefs[0].data], created: false });
  assert.deepEqual(writes, [['stock', 'card-1'], ['invoice', 'invoice-1']]);
});

test('sale retry identity survives a reload without persisting student details', async () => {
  const entries = new Map();
  const storage = {
    getItem: key => entries.get(key) || null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key)
  };
  const first = await loadOrCreateSaleAttempt('student=synthetic;booklet=1', {
    storage,
    createId: () => 'request-1'
  });
  const restored = await loadOrCreateSaleAttempt('student=synthetic;booklet=1', {
    storage,
    createId: () => assert.fail('must reuse the saved request ID')
  });

  assert.equal(restored.id, first.id);
  markSaleAttemptStarted(restored, storage);
  assert.equal(JSON.parse(entries.values().next().value).started, true);
  const differentAttempt = await loadOrCreateSaleAttempt('different sale', {
    storage,
    createId: () => 'request-2'
  });
  assert.notEqual(differentAttempt.id, first.id);
  assert.equal(entries.size, 2);
  assert.doesNotMatch([...entries.values()].join(''), /student=synthetic/);

  clearSaleAttempt(first, storage);
  assert.equal(entries.size, 1);
  clearSaleAttempt(differentAttempt, storage);
  assert.equal(entries.size, 0);
});
