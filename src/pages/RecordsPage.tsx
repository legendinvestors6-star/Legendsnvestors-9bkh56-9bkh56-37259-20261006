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
      try {
        const raw = localStorage.getItem('legend_user');
        if (raw) {
          const u = JSON.parse(raw);
          userId = String(u.id || u.user_id || '');
          phone = u.phone || u.phone_number || u.phoneNumber || '';
          setCurrentUser(u);
        }
      } catch {}
      if (!userId) {
        phone = localStorage.getItem('phone') || '';
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          userId = user.id;
          const { data: profile } = await supabase.from('profiles').select('*').eq('id', user.id).single();
          if (profile) setCurrentUser(profile);
          else {
            const { data: u } = await supabase.from('users').select('*').eq('id', user.id).single();
            setCurrentUser(u);
          }
        } else if (phone) {
          const { data: customUser } = await supabase.from('users').select('*').eq('phone', phone).single();
          if (!customUser) { navigate('/login'); return; }
          setCurrentUser(customUser);
          userId = customUser.id;
        } else {
          navigate('/login'); return;
        }
      }
      if (!userId) { setLoading(false); return; }

      const myPhoneNorm = normalizeUG(phone);

      // 1. DB - by user_id - run separately so one failing table doesn't kill all
      const txRes = await supabase.from('transactions').select('*').eq('user_id', userId).order('created_at', { ascending: false });
      const rechargeRes = await supabase.from('investment_packages').select('*').eq('user_id', userId).order('created_at', { ascending: false });
      const withdrawRes = await supabase.from('withdraw_orders').select('*').eq('user_id', userId).order('created_at', { ascending: false });

      let recharges: any[] = rechargeRes.data || [];

      // 2. DB - by normalized phone
      if (myPhoneNorm) {
        const { data } = await supabase.from('investment_packages').select('*').order('created_at', { ascending: false }).limit(100);
        const ids = new Set(recharges.map((r: any) => String(r.id)));
        (data || []).forEach((r: any) => {
          if (!ids.has(String(r.id)) && normalizeUG(r.phone_number || r.phoneNumber || '') === myPhoneNorm) {
            recharges.push(r);
            ids.add(String(r.id));
          }
        });
      }

      // 3. FIX - THIS WAS MISSING: Merge localStorage, same as Recharge Status
      // This is why Status showed but Records showed 0
      try {
        const local = JSON.parse(localStorage.getItem('legend_recharge_orders') || '[]');
        const ids = new Set(recharges.map((r: any) => String(r.id)));
        const backendIds = new Set(recharges.map((r: any) => String((r as any).backendId || '')));
        local.forEach((o: any) => {
          const matchesUser = String(o.userId || o.user_id || '') === String(userId);
          const matchesLoginPhone = myPhoneNorm && normalizeUG(o.loginPhone || '') === myPhoneNorm;
          const matchesPayPhone = myPhoneNorm && normalizeUG(o.phoneNumber || o.phone_number || '') === myPhoneNorm;
          if (!matchesUser && !matchesLoginPhone && !matchesPayPhone) return;
          if (ids.has(String(o.id)) || backendIds.has(String(o.id))) return;
          recharges.push({
            id: o.id,
            amount: o.amount,
            status: o.status || 'pending',
            payment_method: o.paymentMethod || o.payment_method,
            phone_number: o.phoneNumber || o.phone_number,
            created_at: o.createdAt || o.created_at,
          });
        });
      } catch {}

      console.log('DEBUG Records - userId:', userId, 'phone:', phone, 'norm:', myPhoneNorm, 'recharges found:', recharges.length, 'DB by user_id:', rechargeRes.data?.length, 'DB error:', rechargeRes.error?.message, recharges);
      setDebug({ userId, phone, norm: myPhoneNorm, dbByUser: rechargeRes.data?.length || 0, total: recharges.length, dbError: rechargeRes.error?.message || null });

      const txs = txRes.data || [];
      const withdraws = withdrawRes.data || [];

      const merged = [
        ...txs.map((t: any) => ({
          id: t.id, type: t.type, amount: Number(t.amount),
          description: t.description || t.type, status: t.status || 'completed', createdAt: t.created_at,
        })),
        ...recharges.map((r: any) => {
          const s = (r.status || '').toLowerCase();
          const isApproved = ['approved','completed','success','successful','paid','submitted'].includes(s);
          const isRejected = ['rejected','failed','cancelled','canceled'].includes(s);
          return {
            id: `recharge-${r.id}`, type: 'recharge', amount: Number(r.amount),
            description: `Recharge via ${r.payment_method || r.paymentMethod || 'MTN'} - ${r.status}`,
            status: isApproved ? 'completed' : isRejected ? 'rejected' : 'pending',
            createdAt: r.created_at,
          };
        }),
        ...withdraws.map((w: any) => ({
          id: `withdraw-${w.id}`, type: 'withdraw', amount: -Math.abs(Number(w.amount)),
          description: `Withdraw to ${w.bank || 'account'} - ${w.status}`, status: w.status, createdAt: w.created_at,
        }))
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
  if (tab === 'recharge') filtered = filtered.filter(t => t.type === 'recharge');
  else if (tab === 'withdraw') filtered = filtered.filter(t => t.type === 'withdraw');
  else if (tab === 'income') filtered = filtered.filter(t => t.type === 'income' || t.type === 'checkin');
  else if (tab === 'bonus') filtered = filtered.filter(t => t.type === 'bonus');
  else if (tab === 'referral') filtered = filtered.filter(t => t.type === 'referral');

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
            {debug && <p className="text-gray-700 text-[10px] mt-2">DB by user: {debug.dbByUser} | Total: {debug.total} | Phone: {debug.phone} | Norm: {debug.norm} {debug.dbError ? `| Error: ${debug.dbError}` : ''}</p>}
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
