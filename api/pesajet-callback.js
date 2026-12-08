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

  if (paymentStatus === 'failed') {
    await supabase
      .from('investment_packages')
      .update({ status: 'failed' })
      .eq('id', reference)
      .eq('status', 'pending');
    return res.status(200).json({ ok: true, message: 'Failed payment recorded' });
  }

  const amount = Number(
    payment?.amount ??
    payment?.paid_amount ??
    payment?.total ??
    payload?.amount
  );

  const { data: order, error: findError } = await supabase
    .from('investment_packages')
    .select('id, user_id, amount, status')
    .eq('id', reference)
    .maybeSingle();

  if (findError || !order) {
    console.error('Order not found for reference:', reference, findError?.message);
    return res.status(200).json({ ok: true, message: 'Order not found, ignoring' });
  }

  if (['submitted', 'approved', 'completed', 'success', 'paid'].includes(String(order.status).toLowerCase())) {
    return res.status(200).json({ ok: true, message: 'Already processed' });
  }

  const creditAmount = Number(order.amount) || amount;
  if (!Number.isFinite(creditAmount) || creditAmount <= 0) {
    return res.status(200).json({ ok: true, message: 'Invalid amount' });
  }

  const { data: updated, error: updateError } = await supabase
    .from('investment_packages')
    .update({ status: 'submitted' })
    .eq('id', reference)
    .eq('status', 'pending')
    .select('id, user_id, amount')
    .maybeSingle();

  if (updateError) {
    return res.status(500).json({ ok: false, error: 'Could not update recharge' });
  }
  if (!updated) {
    return res.status(200).json({ ok: true, message: 'Already handled' });
  }

  // ===== FIX: Credit BOTH tables =====
  // 1. Get user from users table to get phone + balance
  const { data: user, error: userError } = await supabase
    .from('users')
    .select('id, balance, phone')
    .eq('id', updated.user_id)
    .maybeSingle();

  if (userError || !user) {
    console.error('User not found for credit:', updated.user_id, userError?.message);
    await supabase.from('investment_packages').update({ status: 'pending' }).eq('id', reference);
    return res.status(500).json({ ok: false, error: 'User not found' });
  }

  // 2. Credit users table (your old code - keep it)
  const { error: creditError } = await supabase
    .from('users')
    .update({ balance: Number(user.balance || 0) + creditAmount })
    .eq('id', updated.user_id);

  if (creditError) {
    console.error('Could not credit users:', creditError.message);
    await supabase.from('investment_packages').update({ status: 'pending' }).eq('id', reference);
    return res.status(500).json({ ok: false, error: 'Could not credit balance' });
  }

  // 3. *** NEW *** Credit platform_users - THIS IS WHAT THE APP READS
  // Try by id first, then by phone (because ids can differ between tables)
  let puCredited = false;

  const { data: puById } = await supabase
    .from('platform_users')
    .select('id, wallet_balance, balance, phone')
    .eq('id', updated.user_id)
    .maybeSingle();

  if (puById) {
    const newBal = Number(puById.wallet_balance ?? puById.balance ?? 0) + creditAmount;
    const { error } = await supabase.from('platform_users')
      .update({ wallet_balance: newBal, balance: newBal })
      .eq('id', puById.id);
    if (!error) puCredited = true;
  }

  // If id didn't match, try by phone
  if (!puCredited && user.phone) {
    const { data: puByPhone } = await supabase
      .from('platform_users')
      .select('id, wallet_balance, balance')
      .eq('phone', user.phone)
      .maybeSingle();

    if (puByPhone) {
      const newBal = Number(puByPhone.wallet_balance ?? puByPhone.balance ?? 0) + creditAmount;
      await supabase.from('platform_users')
        .update({ wallet_balance: newBal, balance: newBal })
        .eq('id', puByPhone.id);
      puCredited = true;
    }
  }

  if (!puCredited) {
    console.error('WARNING: credited users but NOT platform_users for', updated.user_id, user.phone);
  }

  await supabase.from('pesajet_transactions').update({ status: 'completed' }).eq('order_id', reference);
  await supabase.from('recharge_orders').update({ status: 'completed' }).eq('id', reference);

  console.log('Recharge credited BOTH tables:', { reference, user_id: updated.user_id, amount: creditAmount });
  return res.status(200).json({ ok: true, message: 'Recharge processed' });
                                 }
