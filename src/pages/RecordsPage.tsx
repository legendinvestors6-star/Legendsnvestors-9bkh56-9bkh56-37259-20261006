import { useState, useEffect } from 'react';
import { ChevronLeft, Filter } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/lib/supabase';

type Tab = 'all' | 'recharge' | 'withdraw' | 'income' | 'bonus' | 'referral';
const formatUGX = (n: number) => `UGX ${Number(n||0).toLocaleString()}`;

function normalizeUG(p: string): string {
  let s = String(p || '').replace(/\D/g, '');
  if (s.startsWith('256')) s = s.slice(3);
  if (s.startsWith('254')) s = s.slice(3);
  if (s.startsWith('0')) s = s.slice(1);
  return s;
}

export default function RecordsPage() {
  const navigate = useNavigate();
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [debug, setDebug] = useState<any>(null);

  useEffect(() => {
    const load = async () => {
      let userId: string | null = null;
      let phone = '';
      let referralCode = '';
      try {
        const raw = localStorage.getItem('legend_user');
        if (raw) {
          const u = JSON.parse(raw);
          userId = String(u.id || u.user_id || '');
          phone = u.phone || u.phone_number || u.phoneNumber || '';
          referralCode = u.referral_code || u.referralCode || '';
          setCurrentUser(u);
        }
      } catch {}
      if (!phone) phone = localStorage.getItem('phone') || '';

      const allIds: string[] = [];
      if (userId) allIds.push(String(userId));
      let myCode = referralCode;
      if (phone) {
        const [u1, u2] = await Promise.all([
          supabase.from('users').select('id,referral_code').eq('phone', phone).maybeSingle(),
          supabase.from('platform_users').select('id,referral_code,own_referral_code').eq('phone', phone).maybeSingle(),
        ]);
        if (u1.data?.id) allIds.push(String(u1.data.id));
        if (u2.data?.id) allIds.push(String(u2.data.id));
        if (!myCode) myCode = u1.data?.referral_code || u2.data?.referral_code || u2.data?.own_referral_code || '';
        if (!userId && u1.data) { setCurrentUser(u1.data); userId = u1.data.id; }
      }
      if (!userId && allIds.length === 0) { navigate('/login'); return; }
      const uniqueIds = [...new Set(allIds.filter(Boolean))];
      if (!userId) userId = uniqueIds[0];
      const myPhoneNorm = normalizeUG(phone);

      // 1. All source tables in parallel
      const [txRes, rechargeRes, withdrawRes, productsRes, giftsRes, referralsRes] = await Promise.all([
        supabase.from('transactions').select('*').in('user_id', uniqueIds).order('created_at', { ascending: false }).limit(500),
        supabase.from('investment_packages').select('*').in('user_id', uniqueIds).order('created_at', { ascending: false }).limit(500),
        supabase.from('withdraw_orders').select('*').in('user_id', uniqueIds).order('created_at', { ascending: false }).limit(500),
        supabase.from('user_products').select('*').in('user_id', uniqueIds).order('purchase_date', { ascending: false }).limit(500),
        supabase.from('gift_codes').select('*').order('created_at', { ascending: false }).limit(500),
        supabase.rpc('get_admin_referrals'),
      ]);

      let recharges: any[] = rechargeRes.data || [];
      let withdraws: any[] = withdrawRes.data || [];
      let txs: any[] = txRes.data || [];
      const myProducts: any[] = productsRes.data || [];
      const allGifts: any[] = giftsRes.data || [];
      const allReferrals: any[] = referralsRes.data || [];

      // 2. Phone fallback for recharge + withdraw
      if (myPhoneNorm) {
        const [allRecharge, allWithdraw] = await Promise.all([
          supabase.from('investment_packages').select('*').order('created_at', { ascending: false }).limit(200),
          supabase.from('withdraw_orders').select('*').order('created_at', { ascending: false }).limit(200),
        ]);
        const rIds = new Set(recharges.map((r: any) => String(r.id)));
        (allRecharge.data || []).forEach((r: any) => {
          if (!rIds.has(String(r.id)) && normalizeUG(r.phone_number || r.phoneNumber || '') === myPhoneNorm) { recharges.push(r); rIds.add(String(r.id)); }
        });
        const wIds = new Set(withdraws.map((w: any) => String(w.id)));
        (allWithdraw.data || []).forEach((w: any) => {
          if (!wIds.has(String(w.id)) && normalizeUG(w.phone_number || w.phoneNumber || '') === myPhoneNorm) { withdraws.push(w); wIds.add(String(w.id)); }
        });
      }

      // Local recharges
      try {
        const local = JSON.parse(localStorage.getItem('legend_recharge_orders') || '[]');
        const ids = new Set(recharges.map((r: any) => String(r.id)));
        local.forEach((o: any) => {
          const matchesUser = uniqueIds.includes(String(o.userId || o.user_id || ''));
          const matchesPhone = myPhoneNorm && (normalizeUG(o.loginPhone || '') === myPhoneNorm || normalizeUG(o.phoneNumber || o.phone_number || '') === myPhoneNorm);
          if (!matchesUser && !matchesPhone) return;
          if (ids.has(String(o.id))) return;
          recharges.push({ id: o.id, amount: o.amount, status: o.status || 'pending', payment_method: o.paymentMethod || o.payment_method, phone_number: o.phoneNumber, created_at: o.createdAt || o.created_at });
        });
      } catch {}

      // 3. Build Bonus from gift_codes YOU redeemed
      const myGifts = allGifts.filter((g: any) => {
        const used = String(g.used_by || '');
        return used === String(userId) || uniqueIds.includes(used) || normalizeUG(used) === myPhoneNorm || used === phone;
      });

      // 4. Build Referral from get_admin_referrals where YOU are inviter
      const myReferrals = allReferrals.filter((r: any) => {
        return String(r.inviter_phone || '') === phone ||
               normalizeUG(r.inviter_phone || '') === myPhoneNorm ||
               String(r.inviter_code || '').toUpperCase() === String(myCode || '').toUpperCase();
      });

      // 5. Build Income from user_products - daily income per day since purchase
      const incomeEntries: any[] = [];
      myProducts.forEach((p: any) => {
        const daily = Number(p.daily_income || p.dailyIncome || 0);
        if (!daily) return;
        const start = new Date(p.purchase_date || p.created_at || Date.now());
        const days = Math.max(1, Math.floor((Date.now() - start.getTime()) / 86400000) + 1);
        // Show 1 entry per day, capped at 30 so list is not huge
        for (let d = 0; d < Math.min(days, 30); d++) {
          const date = new Date(start.getTime() + d * 86400000);
          incomeEntries.push({
            id: `income-${p.id}-${d}`, type: 'income', amount: daily,
            description: `Daily Income - ${p.product_name || p.productName || 'Product'}`,
            status: 'completed', createdAt: date.toISOString(),
          });
        }
      });

      setDebug({
        tx: txs.length, recharge: recharges.length, withdraw: withdraws.length,
        products: myProducts.length, incomeEntries: incomeEntries.length,
        gifts: myGifts.length, referrals: myReferrals.length,
        phone, norm: myPhoneNorm, code: myCode,
      });

      const merged = [
        ...txs.map((t: any) => ({
          id: String(t.id),
          // Map raw tx types to tabs: bonus stays bonus, referral stays referral, else income
          type: ['bonus','referral','income','checkin'].includes(String(t.type||'').toLowerCase()) ? String(t.type).toLowerCase() : 'income',
          amount: Number(t.amount),
          description: t.description || t.type, status: t.status || 'completed', createdAt: t.created_at,
        })),
        ...recharges.map((r: any) => {
          const s = String(r.status || '').toLowerCase();
          const isApproved = ['approved','completed','success','successful','paid','submitted'].includes(s);
          const isRejected = ['rejected','failed','cancelled','canceled'].includes(s);
          return { id: `recharge-${r.id}`, type: 'recharge', amount: Number(r.amount), description: `Recharge via ${r.payment_method || 'MTN'} - ${r.status}`, status: isApproved ? 'completed' : isRejected ? 'rejected' : 'pending', createdAt: r.created_at };
        }),
        ...withdraws.map((w: any) => {
          const s = String(w.status || '').toLowerCase();
          const normStatus = ['approved','completed'].includes(s) ? 'completed' : s === 'rejected' ? 'rejected' : 'pending';
          return { id: `withdraw-${w.id}`, type: 'withdraw', amount: -Math.abs(Number(w.amount)), description: `Withdraw to ${w.bank || w.bank_card?.bank || w.phone_number || 'account'} - ${s}${normStatus === 'completed' ? ' (Balance deducted)' : normStatus === 'rejected' ? ' (Balance NOT deducted)' : ''}`, status: normStatus, createdAt: w.created_at };
        }),
        ...incomeEntries,
        // Bonus from gift codes
        ...myGifts.map((g: any) => ({
          id: `bonus-${g.id}`, type: 'bonus', amount: Number(g.amount),
          description: `Redeem Code Bonus - ${g.code}`,
          status: 'completed', createdAt: g.used_at || g.created_at,
        })),
        // Referral commission - estimate: if your referral rows have commission, use it, else show as referral entry
        ...myReferrals.map((r: any, i: number) => ({
          id: `referral-${r.new_user_phone || i}-${i}`, type: 'referral',
          amount: Number(r.commission || r.referral_earnings || r.amount || 0),
          description: `Referral - ${r.new_user_name || r.new_user_phone} joined (L${r.level || 1})`,
          status: 'completed', createdAt: r.joined_at || r.created_at || new Date().toISOString(),
        })),
      ].sort((a,b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      setTransactions(merged);
      setLoading(false);
    };
    load();
  }, [navigate]);

  if (loading) return <div className="min-h-screen bg-[#0a0a0a] flex items-center justify-center text-white">Loading...</div>;
  if (!currentUser) return null;

  const tabs: { key: Tab; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'recharge', label: 'Recharge' },
    { key: 'withdraw', label: 'Withdraw' },
    { key: 'income', label: 'Income' },
    { key: 'bonus', label: 'Bonus' },
    { key: 'referral', label: 'Referral' },
  ];

  let filtered = transactions;
  if (tab !== 'all') filtered = filtered.filter(t => t.type === tab);

  if (dateFrom) filtered = filtered.filter(t => new Date(t.createdAt) >= new Date(dateFrom));
  if (dateTo) {
    const toDate = new Date(dateTo);
    toDate.setDate(toDate.getDate() + 1);
    filtered = filtered.filter(t => new Date(t.createdAt) < toDate);
  }

  const getAmountColor = (type: string, amount: number) => {
    if (['income', 'bonus', 'checkin', 'referral'].includes(type)) return '#c9a84c';
    if (amount < 0 || type === 'withdraw') return '#ef4444';
    return '#60a5fa';
  };

  return (
    <div className="app-container min-h-screen" style={{ background: '#0a0a0a' }}>
      <div className="flex items-center gap-3 p-4" style={{ background: '#111111', borderBottom: '1px solid #2a2a2a' }}>
        <button onClick={() => navigate(-1)} className="w-8 h-8 rounded-xl flex items-center justify-center" style={{ background: '#1e1e1e' }}><ChevronLeft size={18} className="text-gray-400" /></button>
        <h1 className="text-white font-bold text-lg flex-1">Records</h1>
        <button onClick={() => setShowFilters(!showFilters)} className="w-8 h-8 rounded-xl flex items-center justify-center" style={{ background: showFilters ? '#c9a84c' : '#1e1e1e' }}><Filter size={14} className={showFilters ? 'text-black' : 'text-gray-400'} /></button>
      </div>
      <div className="flex gap-2 px-4 py-3 overflow-x-auto" style={{ borderBottom: '1px solid #1a1a1a' }}>
        {tabs.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)} className="flex-shrink-0 px-3 py-2 rounded-xl text-xs font-semibold" style={tab === t.key ? { background: 'linear-gradient(135deg, #c9a84c, #f0c040)', color: '#000' } : { background: '#1a1a1a', color: '#666', border: '1px solid #222' }}>{t.label}</button>
        ))}
      </div>
      {showFilters && (
        <div className="px-4 py-3" style={{ background: '#111111', borderBottom: '1px solid #1a1a1a' }}>
          <div className="grid grid-cols-2 gap-2">
            <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="w-full rounded-xl px-3 py-2 text-sm text-white outline-none" style={{ background: '#1e1e1e', border: '1px solid #333' }} />
            <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="w-full rounded-xl px-3 py-2 text-sm text-white outline-none" style={{ background: '#1e1e1e', border: '1px solid #333' }} />
          </div>
        </div>
      )}
      <div className="px-4 mt-3 space-y-2 pb-6">
        {filtered.length === 0 ? (
          <div className="rounded-2xl p-10 text-center mt-4" style={{ background: '#151515' }}>
            <p className="text-gray-600 text-sm">No records found</p>
            {debug && <p className="text-gray-500 text-[10px] mt-2">Tx:{debug.tx} | Recharge:{debug.recharge} | Withdraw:{debug.withdraw} | Products:{debug.products} | Income:{debug.incomeEntries} | Bonus:{debug.gifts} | Referral:{debug.referrals} | Phone:{debug.phone}</p>}
          </div>
        ) : (
          filtered.map(tx => (
            <div key={tx.id} className="rounded-2xl px-4 py-3.5" style={{ background: '#151515', border: '1px solid #2a2a2a' }}>
              <div className="flex justify-between items-start">
                <div><p className="text-gray-300 text-sm">{tx.description}</p><p className="text-gray-600 text-xs mt-0.5">{new Date(tx.createdAt).toLocaleString()}</p></div>
                <div className="text-right ml-2"><p className="font-bold text-sm" style={{ color: getAmountColor(tx.type, tx.amount) }}>{tx.amount >= 0 ? '+' : ''}{formatUGX(tx.amount)}</p><span className="text-[10px] px-2 py-0.5 rounded-full" style={{ background: tx.status === 'completed' ? 'rgba(201,168,76,0.1)' : tx.status === 'rejected' ? 'rgba(239,68,68,0.1)' : 'rgba(251,191,36,0.1)', color: tx.status === 'completed' ? '#c9a84c' : tx.status === 'rejected' ? '#ef4444' : '#fbbf24' }}>{tx.status}</span></div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
                         }
