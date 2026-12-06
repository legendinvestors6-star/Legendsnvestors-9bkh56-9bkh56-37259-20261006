import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Gift, Send } from 'lucide-react';
import { toast } from 'sonner';
import { getCurrentUser, formatUGX } from '@/lib/storage';
import { supabase } from '@/lib/supabase';

export default function RedeemGiftPage() {
  const navigate = useNavigate();
  const [currentUser, setCurrentUser] = useState<any>(() => getCurrentUser());
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const i = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(i);
  }, []);

  // Load fresh balance from DB on mount
  useEffect(() => {
    const load = async () => {
      const u = getCurrentUser();
      if (!u) { navigate('/login'); return; }
      const { data } = await supabase.from('platform_users').select('*').eq('phone', u.phone).maybeSingle();
      if (data) {
        const mapped = { ...u, ...data, balance: Number(data.wallet_balance ?? data.balance ?? u.balance ?? 0) };
        setCurrentUser(mapped);
        try { localStorage.setItem('currentUser', JSON.stringify(mapped)); } catch {}
      }
    };
    load();
  }, [navigate]);

  if (!currentUser) {
    navigate('/login');
    return null;
  }

  const handleRedeem = async () => {
    const trimmedCode = code.trim().toUpperCase();
    if (!trimmedCode) {
      toast.error('Enter gift code');
      return;
    }
    setLoading(true);
    try {
      // Single DB call - checks + marks used + credits BOTH tables
      const { data, error } = await supabase.rpc('redeem_gift_code', {
        p_code: trimmedCode,
        p_phone: currentUser.phone,
      });
      if (error) throw error;

      if (!data?.success) {
        toast.error(data?.message || 'Failed to redeem');
        return;
      }

      const amount = Number(data.amount || 0);
      // Update UI instantly from DB result (accumulative)
      const newBalance = Number(currentUser.balance || 0) + amount;
      const updated = { ...currentUser, balance: newBalance, cumulativeIncome: (currentUser.cumulativeIncome || 0) + amount };
      setCurrentUser(updated);
      try { localStorage.setItem('currentUser', JSON.stringify(updated)); } catch {}

      toast.success(`🎉 Success! ${formatUGX(amount)} added to your balance!`);
      setCode('');
      setTimeout(() => navigate('/mine'), 1500);
    } catch (e: any) {
      console.error('Redeem error:', e);
      toast.error(e.message || 'Redeem failed - Try again');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen" style={{ background: '#000000' }}>
      <div className="flex items-center gap-3 p-4" style={{ background: 'linear-gradient(135deg, #000000, #1a1100)', borderBottom: '1px solid rgba(201,168,76,0.2)' }}>
        <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: '#111111', border: '1px solid #2a2a2a' }}>
          <ArrowLeft size={18} className="text-white" />
        </button>
        <p className="text-white font-black text-lg">Redeem Gift</p>
      </div>

      <div className="p-4 space-y-4">
        <div className="rounded-2xl p-5" style={{ background: 'linear-gradient(135deg, #1a1100, #2d1f00)', border: '1px solid rgba(201,168,76,0.3)' }}>
          <p className="text-white font-black text-base">Legend Investors</p>
          <p className="text-gray-400 text-xs mt-1">Redeem Gift Code - Balance: {formatUGX(currentUser.balance)}</p>
          <a href="https://t.me/legendinvestors" target="_blank" className="mt-4 flex items-center gap-2 rounded-xl px-4 py-3" style={{ background: 'rgba(59,130,246,0.12)', border: '1px solid rgba(59,130,246,0.25)' }}>
            <div className="w-7 h-7 rounded-full flex items-center justify-center" style={{ background: '#3b82f6' }}>
              <Send size={14} className="text-white" />
            </div>
            <span className="text-blue-400 text-sm font-medium">Official Telegram Group</span>
          </a>
        </div>

        <div className="rounded-2xl p-5" style={{ background: '#111111', border: '1px solid #2a2a2a' }}>
          <div className="flex items-center gap-2 mb-3">
            <Gift size={16} className="text-[#c9a84c]" />
            <p className="text-white font-bold text-sm">Gift Code</p>
          </div>
          <input
            value={code}
            onChange={e => setCode(e.target.value.toUpperCase())}
            placeholder="Enter gift code e.g. TOODQ62G"
            className="w-full rounded-xl px-4 py-3.5 text-sm font-black tracking-widest text-white outline-none uppercase"
            style={{ background: '#0a0a0a', border: '1px solid #333' }}
          />
          <button
            onClick={handleRedeem}
            disabled={loading || !code.trim()}
            className="w-full mt-4 py-4 rounded-xl font-black text-black text-sm flex items-center justify-center gap-2"
            style={{
              background: loading || !code.trim() ? '#222' : 'linear-gradient(135deg, #c9a84c, #f0c040)',
              color: loading || !code.trim() ? '#666' : '#000',
              boxShadow: loading ? 'none' : '0 4px 20px rgba(201,168,76,0.3)'
            }}
          >
            <Gift size={16} />
            {loading ? 'Checking...' : 'Confirm'}
          </button>
        </div>

        <div className="rounded-2xl p-4" style={{ background: '#111111', border: '1px solid #2a2a2a' }}>
          <p className="text-[#c9a84c] font-bold text-sm mb-3">How to get gift codes?</p>
          <div className="space-y-2 text-[12px] text-gray-400">
            <p>• Gift codes are created by admin in Admin Panel</p>
            <p>• Join Telegram group to receive codes</p>
            <p>• Each code can only be used once</p>
            <p>• Balance is added instantly</p>
            <p>• Codes expire after 30 minutes</p>
          </div>
        </div>
      </div>
    </div>
  );
  }
