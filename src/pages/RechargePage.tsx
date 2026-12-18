import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Phone, Wallet } from 'lucide-react';
import { supabase } from '@/lib/supabase';

type RechargeStatus = 'idle' | 'loading' | 'verifying' | 'success' | 'failed' | 'timeout';

const MIN_AMOUNT = 15000;
const MAX_AMOUNT = 1100000;
const POLL_INTERVAL_MS = 3000;
const MAX_POLL_ATTEMPTS = 40;

function generateReference(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return `${Math.random().toString(36).slice(2, 11)}${Date.now().toString(36)}`;
}

function getCurrentUserId(): string | null {
  try {
    const raw = localStorage.getItem('legend_user');
    if (raw) {
      const user = JSON.parse(raw);
      if (user?.id) return String(user.id);
      if (user?.user_id) return String(user.user_id);
    }
    return localStorage.getItem('legend_current_user') || localStorage.getItem('user_id');
  } catch { return null; }
}

function getCurrentUserPhone(): string {
  try {
    const raw = localStorage.getItem('legend_user');
    if (raw) {
      const u = JSON.parse(raw);
      return u?.phone || u?.phone_number || u?.phoneNumber || '';
    }
  } catch {}
  return '';
}

function normalizeStatus(value: unknown): string {
  return String(value || '').trim().toLowerCase();
}
function isSuccessfulStatus(status: string): boolean {
  return ['completed', 'approved', 'success', 'successful', 'paid', 'submitted'].includes(status);
}
// FIXED: timeout / timed_out / expired now count as failed - stops polling instead of waiting 120s
function isFailedStatus(status: string): boolean {
  return ['rejected', 'failed', 'cancelled', 'canceled', 'timed_out', 'timeout', 'timedout', 'expired', 'failure'].includes(status);
}

export default function RechargePage() {
  const navigate = useNavigate();
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollAttempts = useRef(0);
  const activeOrder = useRef<{ id: string; userId: string; reference: string } | null>(null);
  const [amount, setAmount] = useState('15000');
  const [phone, setPhone] = useState('');
  const [provider, setProvider] = useState<'mtn' | 'airtel'>('airtel');
  const [status, setStatus] = useState<RechargeStatus>('idle');
  const [currentBalance, setCurrentBalance] = useState(0);
  const [orderId, setOrderId] = useState('');

  const stopPolling = useCallback(() => {
    if (pollTimer.current) { clearTimeout(pollTimer.current); pollTimer.current = null; }
  }, []);

  const refreshBalance = useCallback(async (userId: string) => {
    const { data, error } = await supabase.from('platform_users').select('balance, wallet_balance, cumulative_income, total_earnings').eq('id', userId).maybeSingle();
    if (error || !data) return;
    const balance = Number((data as any).wallet_balance ?? (data as any).balance ?? 0);
    setCurrentBalance(balance);
    try {
      const raw = localStorage.getItem('legend_user');
      if (raw) {
        const user = JSON.parse(raw);
        if (String(user.id) === userId) {
          user.balance = balance;
          user.wallet_balance = balance;
          user.cumulative_income = (data as any).cumulative_income;
          user.total_earnings = (data as any).total_earnings;
          localStorage.setItem('legend_user', JSON.stringify(user));
        }
      }
    } catch {}
  }, []);

  const pollOrderStatus = useCallback(async (id: string, userId: string, reference: string) => {
    pollAttempts.current += 1;
    if (pollAttempts.current > MAX_POLL_ATTEMPTS) {
      setStatus('timeout');
      toast.error('Still waiting. Check Recharge Status before trying again.');
      return;
    }
    try {
      let tx: any = null;
      const queries = [
        { col: 'transaction_id', val: reference },
        { col: 'pesajet_id', val: reference },
        { col: 'order_id', val: reference },
        { col: 'transaction_id', val: id },
        { col: 'pesajet_id', val: id },
        { col: 'order_id', val: id },
      ];
      for (const q of queries) {
        if (!q.val) continue;
        const res = await supabase.from('pesajet_transactions').select('*').eq(q.col, q.val).maybeSingle();
        if (res.data) { tx = res.data; break; }
      }
      // FIXED: Fallback - check investment_packages too, not just pesajet_transactions
      // This catches timeout/failed that webhook wrote to investment_packages
      if (!tx) {
        const { data: pkg } = await supabase.from('investment_packages').select('*').eq('id', reference).maybeSingle();
        if (pkg) tx = { ...pkg, transaction_id: pkg.pesajet_id || reference, order_id: reference };
      }
      if (!tx) {
        const fallback = await supabase.from('pesajet_transactions').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (fallback.data) tx = fallback.data;
      }

      if (tx) {
        const orderStatus = normalizeStatus(tx.status);
        console.log('POLL - tx:', tx.transaction_id, 'status:', orderStatus, 'credited:', tx.credited);
        if (isSuccessfulStatus(orderStatus)) {
          const { data: credit } = await supabase.rpc('credit_pesajet_transaction', {
            p_transaction_id: tx.transaction_id || tx.pesajet_id || tx.order_id || reference,
          });
          console.log('Credit result:', credit);
          stopPolling();
          await refreshBalance(userId);
          setStatus('success');
          toast.success(`Payment confirmed. +UGX ${Number(tx.amount).toLocaleString()} added`);
          return;
        }
        // FIXED: timeout now shows as failed immediately with clear message
        if (isFailedStatus(orderStatus)) {
          stopPolling();
          setStatus('failed');
          if (['timed_out', 'timeout', 'timedout', 'expired'].includes(orderStatus)) {
            toast.error('Prompt timed out. Please try again and enter your PIN quickly (within 30 seconds).');
          } else {
            toast.error('Payment was not completed.');
          }
          return;
        }
      }
    } catch (e) { console.error(e); }
    pollTimer.current = setTimeout(() => { void pollOrderStatus(id, userId, reference); }, POLL_INTERVAL_MS);
  }, [refreshBalance, stopPolling]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem('legend_user');
      if (raw) {
        const user = JSON.parse(raw);
        setCurrentBalance(Number(user.wallet_balance ?? user.balance) || 0);
        if (user.phone) setPhone(String(user.phone));
        else if (user.phone_number) setPhone(String(user.phone_number));
      }
    } catch {}
    return () => stopPolling();
  }, [stopPolling]);

  const handleRecharge = async () => {
    const rechargeAmount = Number(amount);
    const cleanPhone = phone.trim();
    if (!Number.isSafeInteger(rechargeAmount) || rechargeAmount < MIN_AMOUNT || rechargeAmount > MAX_AMOUNT) {
      toast.error(`Enter an amount between UGX ${MIN_AMOUNT.toLocaleString()} and UGX ${MAX_AMOUNT.toLocaleString()}.`);
      return;
    }
    if (!cleanPhone || cleanPhone.replace(/\D/g, '').length < 10) {
      toast.error('Enter a valid Uganda phone number.'); return;
    }
    const userId = getCurrentUserId();
    if (!userId) { navigate('/login'); return; }

    stopPolling(); pollAttempts.current = 0;
    const newOrderId = generateReference();
    activeOrder.current = { id: newOrderId, userId, reference: newOrderId };
    setOrderId(newOrderId);
    setStatus('loading');

    try {
      const local = JSON.parse(localStorage.getItem('legend_recharge_orders') || '[]');
      local.unshift({
        id: newOrderId,
        userId, user_id: userId,
        amount: rechargeAmount,
        status: 'pending',
        paymentMethod: provider, payment_method: provider,
        phoneNumber: cleanPhone, phone_number: cleanPhone,
        createdAt: new Date().toISOString(), created_at: new Date().toISOString(),
        loginPhone: getCurrentUserPhone(),
      });
      localStorage.setItem('legend_recharge_orders', JSON.stringify(local.slice(0, 50)));
    } catch {}

    try {
      const response = await fetch('/api/pesajet/create-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: rechargeAmount, phone: cleanPhone, phone_number: cleanPhone, provider, reference: newOrderId, user_id: userId }),
      });
      const result = await response.json().catch(() => null);
      // FIXED: Show real 404 error if backend file is missing - don't silently poll forever
      if (response.status === 404) {
        throw new Error('Payment API not found (404). Check api/pesajet/create-payment.js exists on Vercel.');
      }
      if (!response.ok || result?.success !== true) {
        if (result?.reference === newOrderId || result?.order_id === newOrderId) {
          setStatus('verifying'); toast.info('Checking order status before retrying.');
          void pollOrderStatus(newOrderId, userId, newOrderId); return;
        }
        throw new Error(result?.error || result?.message || `Payment request failed (${response.status}).`);
      }
      const finalId = result.order_id || newOrderId;
      activeOrder.current = { id: finalId, userId, reference: newOrderId };
      setOrderId(finalId);
      try {
        const local = JSON.parse(localStorage.getItem('legend_recharge_orders') || '[]');
        const idx = local.findIndex((o: any) => o.id === newOrderId);
        if (idx >= 0) { local[idx].backendId = finalId; local[idx].id = finalId; localStorage.setItem('legend_recharge_orders', JSON.stringify(local)); }
      } catch {}
      setStatus('verifying');
      toast.success('Payment request accepted. Check your phone for the PIN prompt.');
      void pollOrderStatus(finalId, userId, newOrderId);
    } catch (error) {
      console.error(error); setStatus('failed');
      toast.error(error instanceof Error ? error.message : 'Could not start payment.');
    }
  };

  const resetRecharge = () => { stopPolling(); pollAttempts.current = 0; activeOrder.current = null; setOrderId(''); setStatus('idle'); };

  return (
    <div className="app-container min-h-screen pb-20" style={{ background: '#0a0a0a' }}>
      <div className="px-6 pt-14 pb-6 text-center">
        <h1 className="text-2xl font-black text-[#c9a84c]">Recharge Account</h1>
        <p className="text-gray-500 text-xs mt-2">Current balance: UGX {currentBalance.toLocaleString()}</p>
      </div>
      <div className="mx-4 rounded-3xl p-6" style={{ background: '#151515', border: '1px solid #2a2a2a' }}>
        {status === 'verifying' ? (
          <div className="text-center py-8">
            <div className="w-20 h-20 mx-auto rounded-full flex items-center justify-center mb-4 text-3xl animate-pulse" style={{ background: '#facc15' }}>📲</div>
            <p className="text-white font-bold text-lg">Check Your Phone</p>
            <p className="text-[#c9a84c] font-black text-xl mt-2">UGX {Number(amount).toLocaleString()}</p>
            <p className="text-white text-sm mt-3">Payment request sent to {phone}.</p>
            <p className="text-yellow-400 text-xs mt-2 animate-pulse">Waiting for provider confirmation…</p>
            <p className="text-gray-500 text-xs mt-3">Enter your PIN only in the official MTN/Airtel prompt.</p>
            <p className="text-gray-600 text-[10px] mt-4 break-all">Reference: {orderId}</p>
            <Link to="/recharge-status" className="mt-4 inline-block w-full py-3 rounded-xl font-bold text-black text-sm text-center" style={{ background: '#c9a84c' }}>View Status</Link>
          </div>
        ) : status === 'success' ? (
          <div className="text-center py-8">
            <div className="w-16 h-16 mx-auto rounded-full flex items-center justify-center mb-4 text-xl" style={{ background: '#22c55e' }}>✓</div>
            <p className="text-white font-bold">Payment Confirmed</p>
            <p className="text-[#c9a84c] font-black text-lg mt-2">UGX {Number(amount).toLocaleString()}</p>
            <p className="text-gray-500 text-sm">Current balance: UGX {currentBalance.toLocaleString()}</p>
            <div className="grid grid-cols-2 gap-3 mt-6">
              <Link to="/product" className="py-3 rounded-xl font-bold text-black text-sm text-center" style={{ background: '#c9a84c' }}>Buy Product →</Link>
              <Link to="/recharge-status" className="py-3 rounded-xl font-bold text-white text-sm text-center" style={{ background: '#1f1f1f', border: '1px solid #333' }}>Status</Link>
            </div>
            <button type="button" onClick={resetRecharge} className="mt-3 w-full py-3 rounded-xl font-bold text-white text-sm" style={{ background: '#1f1f1f' }}>Recharge Again</button>
          </div>
        ) : status === 'failed' || status === 'timeout' ? (
          <div className="text-center py-8">
            <p className="text-white font-bold text-lg">{status === 'failed' ? 'Payment Not Completed' : 'Still Waiting'}</p>
            <p className="text-gray-400 text-sm mt-2">{status === 'failed' ? 'The payment request failed or the provider reported it was not completed.' : 'No final confirmation yet. Check the order status before retrying.'}</p>
            {orderId && <p className="text-gray-600 text-[10px] mt-3 break-all">Reference: {orderId}</p>}
            <Link to="/recharge-status" className="mt-5 inline-block w-full py-3 rounded-xl font-bold text-black text-sm text-center" style={{ background: '#c9a84c' }}>View Status</Link>
            {status === 'timeout' && orderId && activeOrder.current && (
              <button type="button" onClick={() => { pollAttempts.current = 0; setStatus('verifying'); void pollOrderStatus(activeOrder.current!.id, activeOrder.current!.userId, activeOrder.current!.reference); }} className="mt-3 w-full py-3 rounded-xl font-bold text-white text-sm" style={{ background: '#1f1f1f' }}>Check Again</button>
            )}
            <button type="button" onClick={resetRecharge} className="mt-3 w-full py-3 rounded-xl font-bold text-white text-sm" style={{ background: '#1f1f1f' }}>Back</button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-xl p-3 flex justify-between" style={{ background: '#1f1f1f', border: '1px solid #333' }}>
              <span className="text-gray-500 text-xs">Current Wallet</span>
              <span className="text-[#c9a84c] font-bold text-sm">UGX {currentBalance.toLocaleString()}</span>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1.5 block">Amount (UGX)</label>
              <div className="flex items-center rounded-xl px-3 py-3.5" style={{ background: '#1f1f1f', border: '1.5px solid #333' }}>
                <Wallet size={15} className="text-gray-500 mr-2" />
                <input type="number" min={MIN_AMOUNT} max={MAX_AMOUNT} step="1" value={amount} onChange={e => setAmount(e.target.value)} placeholder="30000" className="flex-1 outline-none text-sm text-white bg-transparent placeholder-gray-600" />
              </div>
              <p className="text-[11px] text-gray-600 mt-1">Min UGX {MIN_AMOUNT.toLocaleString()} • Max UGX {MAX_AMOUNT.toLocaleString()}</p>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1.5 block">Provider</label>
              <div className="grid grid-cols-2 gap-3">
                <button type="button" onClick={() => setProvider('mtn')} className="py-3.5 rounded-xl text-sm font-bold" style={{ background: provider === 'mtn' ? 'rgba(201,168,76,0.15)' : '#1f1f1f', border: `1.5px solid ${provider === 'mtn' ? '#c9a84c' : '#333'}`, color: provider === 'mtn' ? '#c9a84c' : 'white' }}>MTN</button>
                <button type="button" onClick={() => setProvider('airtel')} className="py-3.5 rounded-xl text-sm font-bold" style={{ background: provider === 'airtel' ? 'rgba(201,168,76,0.15)' : '#1f1f1f', border: `1.5px solid ${provider === 'airtel' ? '#c9a84c' : '#333'}`, color: provider === 'airtel' ? '#c9a84c' : 'white' }}>Airtel Uganda</button>
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-500 mb-1.5 block">Phone Number</label>
              <div className="flex items-center rounded-xl px-3 py-3.5" style={{ background: '#1f1f1f', border: '1.5px solid #333' }}>
                <Phone size={15} className="text-gray-500 mr-2" />
                <input type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="07XXXXXXXX" autoComplete="tel" className="flex-1 outline-none text-sm text-white bg-transparent placeholder-gray-600" />
              </div>
            </div>
            <button type="button" onClick={() => void handleRecharge()} disabled={status === 'loading'} className="w-full py-4 rounded-xl font-bold text-black text-base mt-2 disabled:opacity-60" style={{ background: '#c9a84c' }}>
              {status === 'loading' ? 'Requesting Payment…' : `Recharge UGX ${Number(amount || 0).toLocaleString()}`}
            </button>
            <p className="text-center text-gray-500 text-[11px]">Wallet credit requires confirmation from the payment provider.</p>
          </div>
        )}
      </div>
      <div className="h-8" />
    </div>
  );
    }
