import { db } from './firebase.js';
import { collection, doc, getDocs, query, runTransaction, Timestamp, where } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

export async function loadActiveOffers(grade) {
  const [offers, catalog] = await Promise.all([
    getDocs(query(collection(db, 'offers'), where('active', '==', true), where('grade', '==', grade))),
    getDocs(collection(db, 'subscriptions'))
  ]);
  const components = new Map(catalog.docs.map(item => [item.id, item.data()]));
  return offers.docs.flatMap(item => {
    const offer = item.data();
    const course = components.get(offer.courseId);
    const booklet = components.get(offer.bookletId);
    if (!course || !booklet || course.grade !== grade || booklet.grade !== grade || course.type !== 'كورسات' || booklet.type !== 'ملازم') return [];
    return [{ ...offer, id: item.id, course, booklet }];
  });
}

export async function saveOfferSale({ requestId, invoiceNumber, offer, student, phone, phoneKey, grade, studyType, payment, recipient, employeeId }) {
  if (!student || !phoneKey || !grade || !employeeId || !Number.isInteger(Number(invoiceNumber)) || Number(invoiceNumber) < 1 ||
      !['نقدي', 'فودافون كاش'].includes(payment)) {
    throw new Error('راجع بيانات الطالب وطريقة الدفع.');
  }
  const offerRef = doc(db, 'offers', offer.id);
  const courseInvoiceRef = doc(db, 'invoices', `${requestId}-course`);
  const bookletInvoiceRef = doc(db, 'invoices', `${requestId}-booklet`);
  const date = Timestamp.now();
  const claims = [offer.courseId, offer.bookletId].map(id => doc(db, 'offerSubscriptionClaims',
    [phoneKey, grade, id].map(encodeURIComponent).join(':')));
  return runTransaction(db, async transaction => {
    const [existingCourse, existingBooklet] = await Promise.all([
      transaction.get(courseInvoiceRef),
      transaction.get(bookletInvoiceRef)
    ]);
    if (existingCourse.exists() || existingBooklet.exists()) {
      if (!existingCourse.exists() || !existingBooklet.exists()) {
        throw new Error('عملية العرض غير مكتملة. راجع الفواتير قبل إعادة المحاولة.');
      }
      const courseInvoice = existingCourse.data();
      const bookletInvoice = existingBooklet.data();
      if (courseInvoice.offerSaleId === requestId && bookletInvoice.offerSaleId === requestId &&
          courseInvoice.offer?.id === offer.id && courseInvoice.phone === phone && courseInvoice.student === student &&
          courseInvoice.payment === payment && courseInvoice.offerPayments?.[0]?.employeeId === employeeId) {
        return { courseInvoice, bookletInvoice };
      }
      throw new Error('رقم العملية مرتبط بالفعل بفاتورة مختلفة.');
    }
    const [current, courseSnapshot, bookletSnapshot, ...existingClaims] = await Promise.all([
      transaction.get(offerRef),
      transaction.get(doc(db, 'subscriptions', offer.courseId)),
      transaction.get(doc(db, 'subscriptions', offer.bookletId)),
      ...claims.map(ref => transaction.get(ref))
    ]);
    const latest = current.data();
    const course = courseSnapshot.data();
    const booklet = bookletSnapshot.data();
    if (!latest?.active || latest.grade !== grade || latest.price !== offer.price || latest.name !== offer.name ||
        latest.courseId !== offer.courseId || latest.bookletId !== offer.bookletId ||
        course?.type !== 'كورسات' || booklet?.type !== 'ملازم' || course.grade !== grade || booklet.grade !== grade ||
        course.name !== offer.course.name || booklet.name !== offer.booklet.name ||
        course.price !== offer.course.price || booklet.price !== offer.booklet.price) {
      throw new Error('العرض أو مكوناته اتغيروا. افتح العروض تاني قبل البيع.');
    }
    if (existingClaims.some(snapshot => snapshot.exists())) throw new Error('أحد الاشتراكين متسجل بالفعل للطالب.');
    const price = Number(latest.price);
    const originalPrice = Number(course.price) + Number(booklet.price);
    if (!Number.isFinite(price) || price < 0 || !Number.isFinite(originalPrice) || price > originalPrice) {
      throw new Error('سعر العرض أو مكوناته غير صالح.');
    }
    const courseInvoiceNumber = Number(invoiceNumber);
    const bookletInvoiceNumber = courseInvoiceNumber + 1;
    const offerDetails = { id: offer.id, name: latest.name, originalPrice, price, kind: 'sale', previousPaid: 0 };
    const sharedDetails = {
      student, phone, grade, studyType, recipient, date, payment,
      isVodafone: payment === 'فودافون كاش',
      offer: offerDetails,
      offerSaleId: requestId,
      courseInvoiceId: courseInvoiceRef.id,
      courseInvoiceNumber,
      bookletInvoiceId: bookletInvoiceRef.id,
      bookletInvoiceNumber,
      amountCollected: price
    };
    const courseInvoice = {
      ...sharedDetails,
      num: courseInvoiceNumber,
      subType: course.type,
      offerRole: 'course',
      linkedInvoiceId: bookletInvoiceRef.id,
      linkedInvoiceNumber: bookletInvoiceNumber,
      items: [{ id: offer.courseId, name: course.name, type: course.type, price: 0 }],
      offerPayments: [{ amount: price, payment, recipient, employeeId, date }]
    };
    const bookletInvoice = {
      ...sharedDetails,
      num: bookletInvoiceNumber,
      subType: booklet.type,
      offerRole: 'booklet',
      linkedInvoiceId: courseInvoiceRef.id,
      linkedInvoiceNumber: courseInvoiceNumber,
      bookletStockDeducted: false,
      items: [{ id: offer.bookletId, name: booklet.name, type: booklet.type, price: 0 }],
      offerPayments: []
    };
    transaction.set(courseInvoiceRef, courseInvoice);
    transaction.set(bookletInvoiceRef, bookletInvoice);
    for (const ref of claims) {
      transaction.set(ref, {
        invoiceId: requestId,
        invoiceIds: [courseInvoiceRef.id, bookletInvoiceRef.id]
      });
    }
    return { courseInvoice, bookletInvoice };
  });
}
