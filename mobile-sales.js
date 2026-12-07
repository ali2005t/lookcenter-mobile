import { db } from './firebase.js';
import { loadActiveOffers, saveOfferSale } from './offer-sale.js';
import {
  clearSaleAttempt,
  findDuplicateSubscriptionNames,
  loadOrCreateSaleAttempt,
  markSaleAttemptStarted,
  runIdempotentSaleTransaction
} from './mobile-sales-helpers.mjs';
import { collection, doc, getDocs, query, where, Timestamp, runTransaction, limit, orderBy } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

const $=id=>document.getElementById(id), money=n=>new Intl.NumberFormat('ar-EG',{maximumFractionDigits:2}).format(Number(n)||0);
const grades=['أولى','ثانية','ثالثة','رابعة'];
const types=[['اشتراك كورسات','كورسات'],['اشتراك ملازم','ملازم'],['محاضرات فردية','محاضرات فردية'],['ملازم فردية','ملازم فردية'],['العروض','العروض']];
let currentProfile,initialized=false,selectedGrade='',activeType='',bookletSelectionMode=false,catalogCache=null,cardCache=null,offers=[],selectedOffer=null,selectedItems=new Map(),nextInvoiceNumber=1,saving=false,lastReceipt;
const isManager=()=>['مدير','admin','manager'].includes(String(currentProfile?.type||'').trim().toLowerCase());
const canCreateSubscriberInvoice=()=>isManager()||currentProfile?.permissions?.includes('create_subscriber_invoice');
const h=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function clearSelection(){selectedItems.clear();selectedOffer=null;drawSelected();}
function renderControls(){const gradesBox=$('grade-options'),typesBox=$('type-options');gradesBox.replaceChildren(...grades.map(grade=>{const b=document.createElement('button');b.type='button';b.className='choice';b.textContent=grade;b.addEventListener('click',()=>{selectedGrade=grade;bookletSelectionMode=false;$('booklet-tools').classList.add('hidden');$('booklet-price-wrap').classList.add('hidden');gradesBox.querySelectorAll('button').forEach(x=>x.classList.toggle('selected',x===b));clearSelection();$('catalog').innerHTML='<p class="muted">اختر نوع الاشتراك لعرض الأصناف المتاحة.</p>';activeType='';typesBox.querySelectorAll('button').forEach(x=>x.classList.remove('selected'));});return b;}));typesBox.replaceChildren(...types.map(([label])=>{const b=document.createElement('button');b.type='button';b.className='type-choice';b.textContent=label;b.addEventListener('click',()=>selectType(label,b));return b;}));}
async function loadCatalog(){if(catalogCache&&cardCache)return;const [subs,cards]=await Promise.all([getDocs(collection(db,'subscriptions')),getDocs(collection(db,'onlineCards'))]);catalogCache=subs.docs.map(d=>({id:d.id,...d.data()}));cardCache=cards.docs.map(d=>({id:d.id,...d.data()}));}
function itemForType(docItem,label){const base=types.find(x=>x[0]===label)?.[1]||label;return docItem.filter(x=>x.published===true&&x.grade===selectedGrade&&String(x.type||'').trim()===base).map(x=>({id:x.id,name:x.name,price:Number(x.price)||0,type:base,subType:label,stock:Number(x.stock)||0,linkedSubscription:x.linkedSubscription||''}));}
function cardItems(label){const eligible=['محاضرات فردية','ملازم فردية'].includes(label);if(!eligible)return[];return cardCache.filter(x=>x.type==='فردي'&&(!Array.isArray(x.individualSubTypes)||x.individualSubTypes.includes(label))).map(x=>({id:x.id,name:x.name,price:Number(x.price)||0,type:label,subType:label,stock:Number(x.stock)||0,isOnlineCard:true}));}
async function selectType(label,button){if(!selectedGrade){$('catalog').innerHTML='<p class="error">اختار الفرقة الأول.</p>';return;}if(label!=='اشتراك ملازم')bookletSelectionMode=false;activeType=label;selectedOffer=null;$('offer-area').classList.toggle('hidden',label!=='العروض');$('booklet-tools').classList.toggle('hidden',label!=='اشتراك ملازم');$('booklet-price-wrap').classList.toggle('hidden',label!=='اشتراك ملازم'||!bookletSelectionMode);$('type-options').querySelectorAll('button').forEach(x=>x.classList.toggle('selected',x===button));if(label==='العروض'){await loadOffers();return;}try{$('catalog').innerHTML='<p class="muted">جارٍ تحميل الاختيارات…</p>';await loadCatalog();const sourceType=bookletSelectionMode?'ملازم فردية':label;let choices=itemForType(catalogCache,sourceType).map(x=>({...x,subType:label}));if(!bookletSelectionMode&&label==='ملازم فردية')choices=[...choices,...cardItems(label)];if(label==='محاضرات فردية')choices=[...choices,...cardItems(label)];renderCatalog(choices,label);}catch(error){console.error(error);$('catalog').innerHTML='<p class="error">تعذر تحميل الاشتراكات من Firebase.</p>';}}
function renderCatalog(items,label){const box=$('catalog');if(!items.length){box.innerHTML='<p class="muted">لا توجد اختيارات منشورة لهذا النوع والفرقة.</p>';return;}box.replaceChildren(...items.sort((a,b)=>String(a.name||'').localeCompare(String(b.name||''),'ar',{numeric:true})).map(item=>{const key=`${label}:${item.id}`,row=document.createElement('label');row.className='catalog-item';const check=document.createElement('input');check.type='checkbox';check.checked=selectedItems.has(key);check.addEventListener('change',()=>{if(check.checked)selectedItems.set(key,item);else selectedItems.delete(key);drawSelected();});const name=document.createElement('span');name.textContent=item.name||'اشتراك';const price=document.createElement('b');price.textContent=`${money(item.price)} جنيه`;row.append(check,name,price);return row;}));}
function drawSelected(){const selected=[...selectedItems.values()];$('selected-items').replaceChildren(...selected.map(x=>{const row=document.createElement('div');row.className='selected-row';const name=document.createElement('span'),price=document.createElement('b');name.textContent=x.name;price.textContent=`${money(x.price)} ج`;row.append(name,price);return row;}));let total=selected.reduce((s,x)=>s+x.price,0);if(selectedOffer)total=Number(selectedOffer.price)||0;if(bookletSelectionMode&&selected.length){const raw=String($('booklet-price').value||'').trim();total=raw&&Number.isFinite(Number(raw))&&Number(raw)>=0?Number(raw):'اكتب سعر الاشتراك';}$('total').textContent=typeof total==='number'?money(total):total;}
async function loadOffers(){const select=$('offer-select');select.innerHTML='<option value="">جارٍ تحميل العروض…</option>';$('offer-status').textContent='';try{offers=await loadActiveOffers(selectedGrade);select.innerHTML='<option value="">اختر عرضًا</option>';for(const offer of offers){const option=document.createElement('option');option.value=offer.id;option.textContent=`${offer.name} — ${money(offer.price)} جنيه`;select.append(option);}if(!offers.length)$('offer-status').textContent='لا توجد عروض متاحة لهذه الفرقة.';}catch(error){console.error(error);select.innerHTML='<option value="">تعذر تحميل العروض</option>';}}
function mapDbType(label){return label.startsWith('اشتراك ')?label.slice('اشتراك '.length):label;}
function normalizePhone(value){let digits=String(value||'').replace(/\D/g,'');if(digits.startsWith('20')&&digits.length>=12)digits=`0${digits.slice(-10)}`;return digits;}
async function fetchInvoiceNumber(){const readLatest=(name,field)=>getDocs(query(collection(db,name),orderBy(field,'desc'),limit(1)));const [invoices,portal,vip]=await Promise.all([readLatest('invoices','num'),readLatest('studentRegistrations','invoiceNumber'),readLatest('vipRegistrations','invoiceNumber').catch(()=>({docs:[]}))]);const nums=[...invoices.docs.map(x=>Number(x.data().num)||0),...portal.docs.map(x=>Number(x.data().invoiceNumber)||0),...vip.docs.map(x=>Number(x.data().invoiceNumber)||0)];nextInvoiceNumber=Math.max(0,...nums)+1;$('invoice-number').textContent=String(nextInvoiceNumber);}
async function checkDuplicateSubscriptions(studentPhone,items){if(!studentPhone)return;const snapshots=await Promise.all(['invoices','studentRegistrations','vipRegistrations'].map(name=>getDocs(query(collection(db,name),where('phone','==',studentPhone))).catch(()=>({docs:[]}))));const duplicates=findDuplicateSubscriptionNames(snapshots,items);if(duplicates.length)throw new Error(`الطالب مشترك بالفعل في: ${duplicates.join('، ')}`);}
function invoiceReceipt(data){return `<h3>LOOK CASHIER</h3><p class="receipt-meta">فاتورة رقم ${data.num}<br>${new Date().toLocaleString('ar-EG')}</p><div class="receipt-row"><span>الطالب</span><b>${h(data.student||'—')}</b></div><div class="receipt-row"><span>الفرقة</span><b>${h(data.grade)}</b></div>${data.items.map(x=>`<div class="receipt-row"><span>${h(x.name)}</span><b>${money(x.price)} ج</b></div>`).join('')}<div class="receipt-row"><span>الدفع</span><b>${h(data.payment)}</b></div><div class="receipt-row receipt-total"><span>الإجمالي</span><b>${money(data.total??data.amountCollected??data.items.reduce((s,x)=>s+x.price,0))} جنيه</b></div><p class="receipt-footer">شكرًا لثقتكم</p>`;}
function showReceipt(data){lastReceipt=data;$('invoice-preview').innerHTML=invoiceReceipt(data);$('invoice-dialog').showModal();}
async function saveSale(event) {
  event.preventDefault();
  if (saving) return;

  const student = $('student').value.trim();
  const phone = $('phone').value.trim();
  const grade = selectedGrade;
  const studyType = $('study-type').value;
  const payment = $('payment').value;
  const selected = [...selectedItems.values()];
  if (!grade || !studyType) return alert('اختار الفرقة ونوع الدراسة.');
  if (!student) return alert('اكتب اسم الطالب.');
  if (selectedOffer) {
    if (!phone || normalizePhone(phone).length < 10) return alert('اكتب رقم هاتف صحيح للعرض.');
    if (!['نقدي', 'فودافون كاش'].includes(payment)) return alert('العروض تقبل الدفع النقدي أو فودافون كاش حسب نظام الكاشير.');
  } else if (!selected.length) {
    return alert('اختار اشتراكًا واحدًا على الأقل.');
  }

  const hasSubscriber = selected.some(item => !['محاضرات فردية', 'ملازم فردية'].includes(item.subType));
  if (hasSubscriber && !canCreateSubscriberInvoice()) return alert('حسابك لا يملك صلاحية إنشاء فواتير الطلاب المشتركين.');

  const baseTotal = selectedOffer ? Number(selectedOffer.price) || 0 : selected.reduce((sum, item) => sum + item.price, 0);
  const total = bookletSelectionMode && activeType === 'اشتراك ملازم'
    ? Number($('booklet-price').value || 0)
    : baseTotal;
  if (bookletSelectionMode && activeType === 'اشتراك ملازم' &&
      (!String($('booklet-price').value || '').trim() || !Number.isFinite(total) || total < 0)) {
    return alert('اكتب سعر إجمالي صحيح لاشتراك الملازم.');
  }

  let installment = null;
  if (payment === 'تقسيط') {
    const installmentTotal = Number($('installment-total').value);
    const paid = Number($('installment-paid').value);
    if (!installmentTotal || paid > installmentTotal) return alert('راجع إجمالي التقسيط والمبلغ المدفوع.');
    installment = {
      total: String(installmentTotal),
      paid: String(paid),
      remaining: String(Math.max(0, installmentTotal - paid))
    };
  }

  const notes = $('notes').value.trim();
  const fingerprint = JSON.stringify({
    student,
    phone,
    grade,
    studyType,
    payment,
    selectedOffer: selectedOffer?.id || null,
    items: selected.map(item => ({
      id: item.id,
      subType: item.subType,
      price: item.price,
      isOnlineCard: Boolean(item.isOnlineCard),
      linkedSubscription: item.linkedSubscription || ''
    })),
    bookletSelectionMode,
    total,
    installment,
    notes,
    employeeId: currentProfile.id
  });

  saving = true;
  const submit = $('sale-form').querySelector('[type="submit"]');
  submit.disabled = true;
  $('sale-status').textContent = 'جارٍ حفظ الفاتورة…';
  try {
    const attempt = await loadOrCreateSaleAttempt(fingerprint, {
      storage: sessionStorage,
      createId: () => doc(collection(db, 'invoices')).id
    });
    await fetchInvoiceNumber();

    if (selectedOffer) {
      const phoneKey = normalizePhone(phone);
      const result = await saveOfferSale({
        requestId: attempt.id,
        invoiceNumber: nextInvoiceNumber,
        offer: selectedOffer,
        student,
        phone,
        phoneKey,
        grade,
        studyType,
        payment,
        recipient: currentProfile.username || currentProfile.name || auth.currentUser.email,
        employeeId: currentProfile.id
      });
      showReceipt({
        ...result.courseInvoice,
        student,
        grade,
        items: [{ name: selectedOffer.course.name, price: 0 }, { name: selectedOffer.booklet.name, price: selectedOffer.price }],
        payment,
        amountCollected: selectedOffer.price
      });
    } else {
      if (!attempt.started) {
        try {
          await checkDuplicateSubscriptions(phone, selected);
        } catch (error) {
          clearSaleAttempt(attempt, sessionStorage);
          throw error;
        }
        markSaleAttemptStarted(attempt, sessionStorage);
      }

      const grouped = new Map();
      for (const item of selected) {
        const label = item.subType;
        if (!grouped.has(label)) grouped.set(label, []);
        grouped.get(label).push(item);
      }

      const invoiceRefs = [];
      let offset = 0;
      for (const [label, items] of grouped) {
        const dbType = mapDbType(label);
        const individual = ['محاضرات فردية', 'ملازم فردية'].includes(label);
        const ref = doc(db, 'invoices', `${attempt.id}-${offset}`);
        const invoiceItems = items.map(item => ({
          id: item.id,
          name: item.name,
          type: item.type || dbType,
          price: Number(item.price) || 0,
          ...(item.isOnlineCard ? { isOnlineCard: true, stock: item.stock } : {}),
          ...(item.linkedSubscription ? { linkedSubscription: item.linkedSubscription } : {})
        }));

        if (bookletSelectionMode && label === 'اشتراك ملازم') {
          const cents = Math.round(total * 100);
          const base = invoiceItems.reduce((sum, item) => sum + Math.max(0, Number(item.price) || 0), 0);
          let assigned = 0;
          invoiceItems.forEach((item, index) => {
            const part = index === invoiceItems.length - 1
              ? cents - assigned
              : base > 0
                ? Math.floor(cents * Math.max(0, Number(item.price) || 0) / base)
                : Math.floor(cents / invoiceItems.length);
            assigned += part;
            item.price = part / 100;
          });
        }

        const data = {
          grade,
          studyType,
          subType: dbType,
          items: invoiceItems,
          payment,
          notes,
          date: Timestamp.now(),
          recipient: currentProfile.username || currentProfile.name || auth.currentUser.email,
          installment: payment === 'تقسيط'
            ? { ...installment, total: String(total), remaining: String(Math.max(0, total - Number(installment.paid))) }
            : null,
          isVodafone: payment === 'فودافون كاش',
          isCustomBookletSubscription: bookletSelectionMode && label === 'اشتراك ملازم',
          ...(bookletSelectionMode && label === 'اشتراك ملازم' ? { subscriptionAmount: total } : {}),
          num: nextInvoiceNumber + offset,
          saleRequestId: attempt.id,
          centerInfo: {
            name: localStorage.getItem('centerName') || 'اسم السنتر',
            address: localStorage.getItem('centerAddress') || '',
            phone1: localStorage.getItem('centerPhone1') || '',
            phone2: localStorage.getItem('centerPhone2') || '',
            phone3: localStorage.getItem('centerPhone3') || '',
            logo: localStorage.getItem('logoSrc') || ''
          },
          linkedSubTypes: [...grouped.keys()].filter(type => type !== label).map(mapDbType),
          ...(individual ? { student: '', phone: '' } : { student, phone }),
          indivNotes: label.includes('ملازم')
            ? invoiceItems.map(item => ({ name: item.name, delivered: false, price: item.price, noteId: item.id }))
            : []
        };
        offset++;
        invoiceRefs.push({ ref, data });
      }

      const saved = await runIdempotentSaleTransaction({
        db,
        runTransaction,
        invoiceRefs,
        requestId: attempt.id,
        writeNewSale: async transaction => {
          const subscriptionIds = [...new Set(selected.filter(item => item.id && !item.isOnlineCard).map(item => item.id))];
          const subscriptionSnapshots = await Promise.all(subscriptionIds.map(id => transaction.get(doc(db, 'subscriptions', id))));
          if (subscriptionSnapshots.some(snapshot => !snapshot.exists())) {
            throw new Error('أحد الاشتراكات لم يعد منشورًا. حدّث الاختيارات وحاول مجددًا.');
          }

          const cardCounts = new Map();
          for (const item of selected.filter(item => item.isOnlineCard)) {
            cardCounts.set(item.id, (cardCounts.get(item.id) || 0) + 1);
          }
          const cardRefs = [...cardCounts.keys()].map(id => doc(db, 'onlineCards', id));
          const cardSnapshots = await Promise.all(cardRefs.map(ref => transaction.get(ref)));
          cardSnapshots.forEach(snapshot => {
            if (!snapshot.exists()) throw new Error('إحدى الكروت غير موجودة.');
            const stock = Number(snapshot.data().stock) || 0;
            const count = cardCounts.get(snapshot.id) || 0;
            if (stock < count) throw new Error('المخزون غير كافٍ للكارت ' + (snapshot.data().name || snapshot.id));
            transaction.update(doc(db, 'onlineCards', snapshot.id), { stock: stock - count });
          });

          for (const { ref, data } of invoiceRefs) transaction.set(ref, data);
          return invoiceRefs.map(({ data }) => data);
        }
      });

      if (saved.created) {
        nextInvoiceNumber += invoiceRefs.length;
        $('invoice-number').textContent = String(nextInvoiceNumber);
      }
      showReceipt({ ...saved.invoices[0], student, items: selected, total });
    }

    $('sale-status').textContent = '';
    $('sale-form').reset();
    selectedGrade = '';
    activeType = '';
    bookletSelectionMode = false;
    $('booklet-tools').classList.add('hidden');
    $('booklet-price-wrap').classList.add('hidden');
    selectedOffer = null;
    selectedItems.clear();
    $('grade-options').querySelectorAll('button').forEach(button => button.classList.remove('selected'));
    $('type-options').querySelectorAll('button').forEach(button => button.classList.remove('selected'));
    $('catalog').innerHTML = '<p class="muted">اختر الفرقة ونوع الاشتراك لعرض الاختيارات.</p>';
    $('selected-items').replaceChildren();
    drawSelected();
    clearSaleAttempt(attempt, sessionStorage);
  } catch (error) {
    console.error(error);
    $('sale-status').textContent = error.message || 'تعذر حفظ الفاتورة.';
  } finally {
    saving = false;
    submit.disabled = false;
  }
}
function updateInstallments(){const t=Number($('installment-total').value)||0,p=Number($('installment-paid').value)||0;$('installment-remaining').value=String(Math.max(0,t-p));}
export function initMobileSales(profile){currentProfile=profile;if(initialized)return;initialized=true;renderControls();$('booklet-toggle').addEventListener('click',async()=>{if(activeType!=='اشتراك ملازم')return;bookletSelectionMode=!bookletSelectionMode;selectedItems.clear();$('booklet-price').value='';$('booklet-price-wrap').classList.toggle('hidden',!bookletSelectionMode);$('booklet-toggle').textContent=bookletSelectionMode?'العودة لاختيار باقة الملازم':'التبديل لاختيار ملازم فردية بسعر إجمالي';drawSelected();await selectType('اشتراك ملازم',$('type-options').querySelectorAll('button')[1]);});$('booklet-price').addEventListener('input',drawSelected);$('sale-form').addEventListener('submit',saveSale);$('offer-select').addEventListener('change',()=>{selectedOffer=offers.find(x=>x.id===$('offer-select').value)||null;selectedItems.clear();drawSelected();});$('payment').addEventListener('change',()=>{$('installment-fields').classList.toggle('hidden',$('payment').value!=='تقسيط');});$('installment-total').addEventListener('input',updateInstallments);$('installment-paid').addEventListener('input',updateInstallments);$('close-invoice').addEventListener('click',()=>$('invoice-dialog').close());$('download-image').addEventListener('click',downloadReceipt);$('share-invoice').addEventListener('click',downloadReceipt);fetchInvoiceNumber().catch(e=>console.warn('Invoice number unavailable',e));}
export function clearMobileSales(){currentProfile=null;}
async function downloadReceipt(){if(!lastReceipt)return;const canvas=document.createElement('canvas');canvas.width=900;canvas.height=400+(lastReceipt.items?.length||0)*65;const c=canvas.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,canvas.width,canvas.height);c.direction='rtl';c.textAlign='center';c.fillStyle='#123b58';c.font='bold 42px sans-serif';c.fillText('LOOK CASHIER',450,62);c.font='24px sans-serif';c.fillStyle='#536979';c.fillText(`فاتورة رقم ${lastReceipt.num} • ${new Date().toLocaleDateString('ar-EG')}`,450,108);c.textAlign='right';c.fillStyle='#183247';c.font='bold 26px sans-serif';c.fillText(`الطالب: ${lastReceipt.student||'—'}`,830,164);c.font='22px sans-serif';c.fillText(`الفرقة: ${lastReceipt.grade||'—'}`,830,204);let y=265;for(const item of lastReceipt.items||[]){c.fillStyle='#e9eff1';c.fillRect(65,y-34,770,54);c.fillStyle='#183247';c.textAlign='right';c.fillText(item.name,800,y);c.textAlign='left';c.fillText(`${money(item.price)} ج`,100,y);y+=65;}c.fillStyle='#126b5c';c.textAlign='right';c.font='bold 30px sans-serif';c.fillText(`الإجمالي: ${money(lastReceipt.amountCollected??lastReceipt.total??(lastReceipt.items||[]).reduce((s,x)=>s+(Number(x.price)||0),0))} جنيه`,830,y+12);const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));const file=new File([blob],`invoice-${lastReceipt.num}.png`,{type:'image/png'});if(navigator.canShare?.({files:[file]})){await navigator.share({files:[file],title:`فاتورة ${lastReceipt.num}`});return;}const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=file.name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}
