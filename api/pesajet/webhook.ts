export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method === 'GET') return res.status(200).json({ message: 'API is working' });

  try {
    const { amount, phone, provider } = req.body || {};

    // FIX: Never default to your number
    if (!phone) {
      return res.status(400).json({ error: 'NO PHONE RECEIVED FROM FRONTEND - check field name' });
    }

    console.log('PAYMENT REQUEST FOR:', phone, amount, provider);

    const reference = `LEGEND-${Date.now()}-${Math.floor(Math.random()*1000)}`;

    // TODO: Your real Pesajet call must go HERE, using `phone` from above
    // If you still have the fake return, replace it with the Pesajet fetch

    return res.status(200).json({
      reference,
      status: 'pending',
      amount: amount || 15000,
      phone: phone, // <- now uses the REAL user phone, no fallback
      message: 'STK Push initiated'
    });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
}
