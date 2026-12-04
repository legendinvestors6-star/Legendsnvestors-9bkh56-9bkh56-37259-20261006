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
  if (['payment.failed', 'payment.cancelled', 'payment.canceled'].includes(event) ||
      ['failed', 'cancelled', 'canceled', 'rejected', 'expired'].includes(status)) {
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

  console.log('PesaJet callback received:', JSON.stringify(payload).slice(0, 1000));

  const payment = payload?.data ?? payload;
  const reference =
    payment?.reference ||
    payment?.order_id ||
    payment?.orderId ||
    payment?.external_reference ||
    payment?.metadata?.reference ||
    payment?.metadata?.order_id ||
    payload?.reference;

  if (!reference || typeof reference !== 'string') {
    console.log('Missing reference, ignoring. Payload:', payload);
    // Return 200 so PesaJet doesn't keep retrying a bad payload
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

  // FAILED -> mark failed (no product_name filter - your rows don't have it)
  if (paymentStatus === 'failed') {
    await supabase
      .from('investment_packages')
      .update({ status: 'failed' })
      .eq('id', reference)
      .eq('status', 'pending');
    return res.status(200).json({ ok: true, message: 'Failed payment recorded' });
  }

  // SUCCESS -> pending -> submitted + credit users.balance
  const amount = Number(
    payment?.amount ??
    payment?.paid_amount ??
    payment?.total ??
    payload?.amount
  );

  // 1. Find the order first - don't trust callback amount alone
  const { data: order, error: findError } = await supabase
    .from('investment_packages')
    .select('id, user_id, amount, status')
    .eq('id', reference)
    .maybeSingle();

  if (findError || !order) {
    console.error('Order not found for reference:', reference, findError?.message);
    return res.status(200).json({ ok: true, message: 'Order not found, ignoring' });
  }

  // Idempotency: if already submitted/approved/completed, don't credit twice
  if (['submitted', 'approved', 'completed', 'success', 'paid'].includes(String(order.status).toLowerCase())) {
    console.log('Already processed:', reference, order.status);
    return res.status(200).json({ ok: true, message: 'Already processed' });
  }

  // Use DB amount (source of truth), fallback to callback amount
  const creditAmount = Number(order.amount) || amount;
  if (!Number.isFinite(creditAmount) || creditAmount <= 0) {
    console.error('Invalid amount for:', reference, order);
    return res.status(200).json({ ok: true, message: 'Invalid amount' });
  }

  // 2. Change pending -> submitted (only if still pending, prevents double credit)
  const { data: updated, error: updateError } = await supabase
    .from('investment_packages')
    .update({ status: 'submitted' })
    .eq('id', reference)
    .eq('status', 'pending')
    .select('id, user_id, amount')
    .maybeSingle();

  if (updateError) {
    console.error('Could not update order:', updateError.message);
    return res.status(500).json({ ok: false, error: 'Could not update recharge' });
  }
  if (!updated) {
    console.log('Order was not pending (already handled):', reference);
    return res.status(200).json({ ok: true, message: 'Already handled' });
  }

  // 3. Credit users.balance - NOT wallets, NOT platform_users
  const { data: user, error: userError } = await supabase
    .from('users')
    .select('id, balance')
    .eq('id', updated.user_id)
    .maybeSingle();

  if (userError || !user) {
    console.error('User not found for credit:', updated.user_id, userError?.message);
    // Roll back status so it can be retried
    await supabase.from('investment_packages').update({ status: 'pending' }).eq('id', reference);
    return res.status(500).json({ ok: false, error: 'User not found' });
  }

  const { error: creditError } = await supabase
    .from('users')
    .update({ balance: Number(user.balance || 0) + creditAmount })
    .eq('id', updated.user_id);

  if (creditError) {
    console.error('Could not credit balance:', creditError.message);
    await supabase.from('investment_packages').update({ status: 'pending' }).eq('id', reference);
    return res.status(500).json({ ok: false, error: 'Could not credit balance' });
  }

  // 4. Also mark pesajet_transactions / recharge_orders if they exist (ignore errors)
  await supabase.from('pesajet_transactions').update({ status: 'completed' }).eq('order_id', reference);
  await supabase.from('recharge_orders').update({ status: 'completed' }).eq('id', reference);

  console.log('Recharge credited:', { reference, user_id: updated.user_id, amount: creditAmount, newBalance: Number(user.balance || 0) + creditAmount });
  return res.status(200).json({ ok: true, message: 'Recharge processed' });
}
