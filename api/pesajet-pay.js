// api/pesajet-pay.js - REAL PesaJet COLLECTION
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = createClient(supabaseUrl, supabaseKey);

// 075... -> +25675...
function normalizePhone(phone) {
  let p = String(phone || '').replace(/\s/g, '');
  if (p.startsWith('+')) return p;
  if (p.startsWith('0')) return '+256' + p.slice(1);
  if (p.startsWith('256')) return '+' + p;
  return '+256' + p;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { userId, amount, phoneNumber, paymentMethod } = req.body;
    if (!userId || !amount || !phoneNumber) {
      return res.status(400).json({ error: 'Missing userId, amount or phoneNumber' });
    }

    const cleanPhone = normalizePhone(phoneNumber);
    const totalAmount = Math.round(Number(amount));
    const orderId = 'pesajet-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);

    // Provider: mtn or airtel - lowercase as PesaJet wants
    let provider = String(paymentMethod || 'MTN').toLowerCase();
    if (provider.includes('airtel')) provider = 'airtel';
    else provider = 'mtn';

    // 1. Save order
    const { error: insertError } = await supabase.from('investment_packages').insert({
      id: orderId,
      user_id: userId,
      amount: totalAmount,
      product_name: 'RECHARGE',
      status: 'pending',
      payment_method: provider.toUpperCase(),
      phone_number: cleanPhone,
      submitted_at: new Date().toISOString()
    });
    if (insertError) return res.status(500).json({ error: insertError.message });

    await supabase.from('pesajet_transactions').insert({
      order_id: orderId,
      reference: orderId,
      phone_number: cleanPhone,
      amount: totalAmount,
      status: 'pending'
    }).then(() => {});

    // 2. REAL PesaJet call - EXACT format from docs
    const pesajetRes = await fetch('https://payments.pesajet.com/api/v1/payments', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': process.env.PESAJET_API_KEY, // <-- NEVER hardcode key here
      },
      body: JSON.stringify({
        type: 'COLLECTION',
        amount: totalAmount,
        currency: 'UGX',
        phoneNumber: cleanPhone, // +256...
        provider: provider, // mtn / airtel
        reference: orderId,
        idempotencyKey: orderId + '-attempt-1',
      }),
    });

    const pesajetData = await pesajetRes.json().catch(() => ({}));
    console.log('PesaJet initiate:', { orderId, cleanPhone, provider, status: pesajetRes.status, pesajetData });

    if (!pesajetRes.ok) {
      await supabase.from('investment_packages').update({ status: 'failed' }).eq('id', orderId);
      return res.status(500).json({ error: pesajetData?.message || pesajetData?.error || 'PesaJet failed to send prompt' });
    }

    return res.status(200).json({
      success: true,
      orderId,
      message: 'Prompt sent to your phone - enter PIN to confirm',
      data: pesajetData,
    });

  } catch (e) {
    console.error('pesajet-pay error:', e);
    return res.status(500).json({ error: e.message });
  }
}
