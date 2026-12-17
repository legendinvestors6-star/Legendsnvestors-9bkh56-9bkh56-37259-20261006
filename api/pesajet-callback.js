import { createClient } from '@supabase/supabase-js';

export const config = {
  api: { bodyParser: false },
};

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function getPaymentStatus(payload) {
  const event = String(payload?.event || payload?.type || payload?.data?.event || '').toLowerCase();
  const status = String(
    payload?.status ||
    payload?.payment_status ||
    payload?.state ||
    payload?.data?.status ||
    payload?.data?.payment_status ||
    payload?.data?.state ||
    ''
  ).toLowerCase();

  if (['payment.completed', 'payment.success', 'payment.succeeded'].includes(event) ||
      ['success', 'successful', 'completed', 'paid', 'approved', 'confirmed', 'submitted'].includes(status)) {
    return 'success';
  }
  // FIXED: added timed_out, timeout, expired, failure
  if (['payment.failed', 'payment.cancelled', 'payment.canceled', 'payment.timed_out', 'payment.timeout', 'payment.expired'].includes(event) ||
      ['failed', 'failure', 'cancelled', 'canceled', 'rejected', 'expired', 'timed_out', 'timeout', 'timedout'].includes(status)) {
    return 'failed';
  }
  return 'pending';
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    console.error('Webhook config missing SUPABASE_URL / SERVICE_ROLE');
    return res.status(500).json({ ok: false, error: 'Webhook is not configured' });
  }

  let rawBody;
  try { rawBody = await readRawBody(req); }
  catch { return res.status(400).json({ ok: false, error: 'Could not read request body' }); }

  let payload;
  try { payload = JSON.parse(rawBody.toString('utf8')); }
  catch { return res.status(400).json({ ok: false, error: 'Invalid JSON payload' }); }

  console.log('PesaJet callback received:', JSON.stringify(payload).slice(0, 2000));

  const payment = payload?.data ?? payload;

  // FIXED: collect ALL possible references - PesaJet sends different names
  const reference =
    payment?.reference ||
    payment?.order_id ||
    payment?.orderId ||
    payment?.external_reference ||
    payment?.external_id ||
    payment?.transaction_id ||
    payment?.transactionId ||
    payment?.id ||
    payment?.metadata?.reference ||
    payment?.metadata?.order_id ||
    payment?.metadata?.orderId ||
    payload?.reference ||
    payload?.transaction_id;

  if (!reference || typeof reference !== 'string') {
    return res.status(200).json({ ok: true, message: 'Missing reference' });
  }

  const paymentStatus = getPaymentStatus(payload);
  console.log('PesaJet callback:', { reference, paymentStatus });

  if (paymentStatus === 'pending') {
    return res.status(200).json({ ok: true, message: 'Non-final callback received' });
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // FIXED: Resolve real order_id - reference might be PesaJet transaction_id, not your order id
  let orderId = reference;

  // 1. Try pesajet_transactions table first - it maps pesajet_id -> order_id
  const { data: tx } = await supabase
    .from('pesajet_transactions')
    .select('order_id, transaction_id, reference')
    .or(`transaction_id.eq.${reference},reference.eq.${reference},order_id.eq.${reference}`)
    .maybeSingle();

  if (tx?.order_id) orderId = tx.order_id;

  // 2. If still not found, try recharge_orders
  if (!tx) {
    const { data: ro } = await supabase
      .from('recharge_orders')
      .select('id')
      .or(`id.eq.${reference},transaction_id.eq.${reference},reference.eq.${reference}`)
      .maybeSingle();
    if (ro?.id) orderId = ro.id;
  }

  if (paymentStatus === 'failed') {
    // FIXED: mark failed in ALL tables, not just investment_packages
    await supabase.from('investment_packages').update({ status: 'failed' }).eq('id', orderId).eq('status', 'pending');
    await supabase.from('recharge_orders').update({ status: 'failed' }).eq('id', orderId);
    await supabase.from('pesajet_transactions').update({ status: 'failed' }).or(`order_id.eq.${orderId},transaction_id.eq.${reference},reference.eq.${reference}`);
    return res.status(200).json({ ok: true, message: 'Failed / timed out payment recorded' });
  }

  // SUCCESS path
  const { data: order, error: findError } = await supabase
    .from('investment_packages')
    .select('id, user_id, amount, status, credited')
    .eq('id', orderId)
    .maybeSingle();

  if (findError || !order) {
    console.error('Order not found for reference:', reference, 'resolved:', orderId, findError?.message);
    return res.status(200).json({ ok: true, message: 'Order not found, ignoring' });
  }

  if (['submitted', 'approved', 'completed', 'success', 'paid'].includes(String(order.status).toLowerCase()) && order.credited) {
    return res.status(200).json({ ok: true, message: 'Already processed' });
  }

  const { data: creditResult, error: creditError } = await supabase.rpc('credit_investment_recharge', { p_id: orderId });

  if (creditError) {
    console.error('Credit failed:', creditError.message);
    return res.status(500).json({ ok: false, error: 'Could not credit balance' });
  }

  console.log('Recharge credited via function:', { orderId, result: creditResult });

  await supabase.from('pesajet_transactions').update({ status: 'completed' }).eq('order_id', orderId);
  await supabase.from('recharge_orders').update({ status: 'completed' }).eq('id', orderId);

  return res.status(200).json({ ok: true, message: 'Recharge processed' });
      }
