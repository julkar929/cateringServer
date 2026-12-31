import express, { type Express } from 'express';
import crypto from 'node:crypto';
import { store } from './store.ts';
import { db, saveStore } from './db.ts';

const base = () => process.env.SSL_BASE || 'https://sandbox.sslcommerz.com';
const appUrl = () => (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
const pending = () => db().collection<{ _id: string; bookingId: string }>('pendingPayments');

export async function startPayment(bookingId: string, email: string): Promise<string> {
  const booking = store.bookings.find((b) => b.id === bookingId)!;
  const tranId = `CP-${crypto.randomBytes(10).toString('hex')}`;
  const callback = (r: string) => `${appUrl()}/api/payments/callback/${r}/${tranId}`;
  const res = await fetch(`${base()}/gwprocess/v4/api.php`, {
    method: 'POST',
    body: new URLSearchParams({
      store_id: process.env.SSL_STORE_ID || '', store_passwd: process.env.SSL_STORE_PASS || '',
      total_amount: String(booking.totalAmount), currency: 'BDT', tran_id: tranId,
      success_url: callback('success'), fail_url: callback('fail'), cancel_url: callback('cancel'),
      cus_name: booking.customerName, cus_email: email, cus_phone: '01700000000',
      cus_add1: 'Dhaka', cus_city: 'Dhaka', cus_country: 'Bangladesh',
      shipping_method: 'NO', product_name: booking.packageName, product_category: 'Catering', product_profile: 'general',
    }),
  });
  const data: any = await res.json();
  if (!data.GatewayPageURL) throw new Error(data.failedreason || 'Payment gateway unavailable.');
  await pending().insertOne({ _id: tranId, bookingId });
  return data.GatewayPageURL;
}

// Must be registered before the CSRF check: the gateway posts from its own origin.
export function registerCallbacks(app: Express): void {
  app.post('/api/payments/callback/:result/:tranId', express.urlencoded({ extended: false }), async (req, res) => {
    const { result, tranId } = req.params;
    const found = await pending().findOne({ _id: tranId }).catch(() => null);
    const booking = store.bookings.find((b) => b.id === found?.bookingId);
    const back = (state: string) =>
      res.redirect(303, `${appUrl()}/dashboard/customer/bookings/${booking?.id ?? ''}?payment=${state}`);
    if (!booking || result !== 'success') return back('failed');
    try {
      const query = new URLSearchParams({ val_id: String(req.body.val_id || ''), format: 'json',
        store_id: process.env.SSL_STORE_ID || '', store_passwd: process.env.SSL_STORE_PASS || '' });
      const v: any = await (await fetch(`${base()}/validator/api/validationserverAPI.php?${query}`)).json();
      const valid = ['VALID', 'VALIDATED'].includes(v.status) && v.tran_id === tranId
        && v.currency_type === 'BDT' && Number(v.amount) === booking.totalAmount;
      if (!valid) return back('failed');
      if (booking.paymentStatus !== 'paid') {
        const txn = store.recordVerifiedPayment(booking, 'SSLCommerz');
        txn.transactionId = tranId;
        txn.gatewayReference = v.bank_tran_id;
      } else if (!store.transactions.some((t) => t.transactionId === tranId)) {
        console.error(`Second payment received, refund needed: ${tranId}`);
      }
      await saveStore();
      return back('success');
    } catch (err) {
      console.error(err);
      return back('failed');
    }
  });
}
