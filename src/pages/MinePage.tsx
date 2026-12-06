import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Info, Shield, ListOrdered, Headphones, CreditCard, Gift, LogOut, ChevronRight, CreditCard as RechargeIcon, ArrowDownToLine, Activity, TrendingUp, UserCircle, Users } from 'lucide-react';
import AppLayout from '@/components/layout/AppLayout';
import { getCurrentUser, setCurrentUser as saveUser, formatUGX, getFreshBalanceFromSupabase } from '@/lib/storage';
import { supabase } from '@/lib/supabase';

export default function MinePage() {
  const navigate = useNavigate();
  const [currentUser, setUser] = useState(getCurrentUser());
  const [isSyncing, setIsSyncing] = useState(true);
  const [cumulative, setCumulative] = useState(0);
  const [referralComm, setReferralComm] = useState(0);
  const [teamCount, setTeamCount] = useState(0);
  const [l1Investors, setL1Investors] = useState(0);

  useEffect(() => {
    const syncBalance = async () => {
      const u = getCurrentUser();
      if (!u) { navigate('/'); return; }

      const noSyncUntil = Number(sessionStorage.getItem('legend_no_sync_until') || 0);
      if (Date.now() < noSyncUntil) { setIsSyncing(false); loadStats(u); return; }

      try {
        const fresh = await getFreshBalanceFromSupabase(u.id, u.phone);
        if (fresh !== null && fresh !== Number(u.balance || 0)) {
          const updated = { ...u, balance: fresh };
          saveUser(updated);
          localStorage.setItem('legend_user', JSON.stringify(updated));
          setUser(updated);
        }
      } catch (e) { console.log('Mine sync fail', e); }
      setIsSyncing(false);
      loadStats(u);
    };
    syncBalance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate]);

  // ✅ FIXED: Cumulative from DB users.cumulative_income (single source of truth)
  // BEFORE bug: only counted ['income','bonus','referral','checkin'] and only 1 user_id.
  // It missed 'daily_income' (4500) + 'gift' (300), and users.id != platform_users.id,
  // so it found 0 txs and fell back to stale localStorage 0.
  const loadStats = async (u: any) => {
    const phone = u?.phone || '';
    if (!phone) return;
    try {
      // 1. FIXED Cumulative: read from DB, never from localStorage
      const ids = new Set<string>([String(u.id)]);
      const { data: puRow } = await supabase.from('platform_users').select('id,cumulative_income').eq('phone', phone).maybeSingle();
      const { data: uRow } = await supabase.from('users').select('id,cumulative_income').eq('phone', phone).maybeSingle();
      if (puRow?.id) ids.add(String(puRow.id));
      if (uRow?.id) ids.add(String(uRow.id));
      const dbCumulative = Math.max(Number(puRow?.cumulative_income || 0), Number(uRow?.cumulative_income || 0));

      // 2. Also sum transactions across BOTH ids with ALL income types
      const { data: txs } = await supabase.from('transactions').select('type,amount').in('user_id', [...ids]).limit(500);
      const INCOME_TYPES = ['daily_income', 'gift', 'bonus', 'referral', 'checkin', 'income', 'daily', 'task'];
      let txTotal = 0;
      (txs || []).forEach((t: any) => {
        if (INCOME_TYPES.includes(String(t.type || '').toLowerCase())) txTotal += Number(t.amount || 0);
      });

      // DB is source of truth (13800). txTotal should match it.
      const total = Math.max(dbCumulative, txTotal);
      setCumulative(total);
      // Keep local in sync so it never shows stale 0 again
      try {
        const updated = { ...u, cumulativeIncome: total };
        saveUser(updated);
        localStorage.setItem('legend_user', JSON.stringify(updated));
        localStorage.setItem('currentUser', JSON.stringify(updated));
        setUser(updated);
      } catch {}

      // Team + Referral commission
      const { data: team } = await supabase.rpc('get_team_stats', { p_phone: phone });
      const members = team || [];
      setTeamCount(members.length);
      if (members.length === 0) return;

      const mIds = members.map((m: any) => String(m.member_id || m.id)).filter(Boolean);
      const mPhones = members.map((m: any) => m.member_phone).filter(Boolean);
      const [byId, byPhone] = await Promise.all([
        supabase.from('user_products').select('id,user_id,price,purchase_price,amount,phone_number').in('user_id', mIds).limit(500),
        mPhones.length ? supabase.from('user_products').select('id,user_id,price,purchase_price,amount,phone_number').in('phone_number', mPhones).limit(500) : { data: [] as any[] },
      ]);
      const all = [...(byId.data || []), ...(byPhone.data || [])];
      const seen = new Set();
      const uniq = all.filter((p: any) => { const k = String(p.id || `${p.user_id}-${p.price}`); if (seen.has(k)) return false; seen.add(k); return true; });
      const levelById = new Map(members.map((m: any) => [String(m.member_id), Number(m.level)]));
      const levelByPhone = new Map(members.map((m: any) => [String(m.member_phone), Number(m.level)]));
      const RATES: Record<number, number> = { 1: 0.27, 2: 0.02, 3: 0.01 };
      let totalComm = 0;
      const l1Buyers = new Set<string>();
      uniq.forEach((p: any) => {
        const amt = Number(p.price || p.purchase_price || p.amount || 0);
        let lvl = levelById.get(String(p.user_id));
        if (!lvl && p.phone_number) lvl = levelByPhone.get(String(p.phone_number));
        if (!lvl) return;
        totalComm += Math.floor(amt * (RATES[lvl] || 0));
        if (lvl === 1) l1Buyers.add(String(p.user_id || p.phone_number));
      });
      setReferralComm(totalComm);
      setL1Investors(l1Buyers.size);
    } catch (e) { console.error(e); }
  };

  if (!currentUser) { navigate('/'); return null; }

  const handleSignOut = () => {
    saveUser(null as any);
    localStorage.removeItem('legend_user');
    navigate('/login');
  };

  const menuItems = [
    { icon: UserCircle, label: 'Edit Profile', path: '/profile' },
    { icon: Info, label: 'About Us', path: '/about' },
    { icon: Shield, label: 'Regulation', path: '/regulation' },
    { icon: ListOrdered, label: 'Records', path: '/records' },
    { icon: Headphones, label: 'Customer Service', path: '/customer-service' },
    { icon: CreditCard, label: 'Bind Bank Card', path: '/bind-card' },
    { icon: TrendingUp, label: 'Recharge Status', path: '/recharge-status' },
    { icon: Activity, label: 'Withdrawal Status', path: '/withdraw-status' },
    { icon: Gift, label: 'Redeem Gift', path: '/redeem' },
  ];

  const referralCode = currentUser.referralCode || currentUser.referral_code || 'N/A';

  return (
    <AppLayout>
      {/* Profile Header */}
      <div className="mx-4 mt-4 rounded-2xl p-5" style={{ background: 'linear-gradient(135deg, #1a1400, #2a2000)', border: '1px solid rgba(201,168,76,0.3)' }}>
        <div className="flex items-center gap-3 mb-4">
          <div className="w-14 h-14 rounded-full flex items-center justify-center" style={{ background: 'rgba(201,168,76,0.15)', border: '2px solid #c9a84c' }}>
            <div className="flex flex-col gap-0.5">
              <div className="w-4 h-0.5 bg-[#c9a84c] rounded-full" />
              <div className="w-4 h-0.5 bg-[#c9a84c] rounded-full" />
              <div className="w-4 h-0.5 bg-[#c9a84c] rounded-full" />
            </div>
          </div>
          <div>
            <p className="text-white font-bold">{currentUser.phone}</p>
            <div className="flex items-center gap-1.5 mt-1">
              <span className="text-[10px] font-bold text-black px-2 py-0.5 rounded-full gold-gradient">Lv{currentUser.level || 1}</span>
              <span className="text-gray-500 text-xs">Referral: {referralCode}</span>
            </div>
          </div>
        </div>

        <div className="mb-3">
          <p className="text-gray-500 text-xs mb-1">Balance {isSyncing ? '(syncing...)' : ''}</p>
          <p className="text-[#c9a84c] text-3xl font-black">{formatUGX(currentUser.balance)}</p>
        </div>

        {/* ✅ NEW: Cumulative + Referral + Team - matches Home */}
        <div className="grid grid-cols-3 gap-2 mb-3">
          <button onClick={() => navigate('/records')} className="rounded-xl p-2.5 text-center" style={{ background: 'rgba(0,0,0,0.4)' }}>
            <p className="text-white font-black text-[13px]">{formatUGX(cumulative)}</p>
            <p className="text-gray-500 text-[9px] mt-0.5">Cumulative Income</p>
          </button>
          <button onClick={() => navigate('/team')} className="rounded-xl p-2.5 text-center" style={{ background: 'rgba(0,0,0,0.4)' }}>
            <p className="text-[#c9a84c] font-black text-[13px]">{formatUGX(referralComm)}</p>
            <p className="text-gray-500 text-[9px] mt-0.5">Referral Commission</p>
          </button>
          <button onClick={() => navigate('/team')} className="rounded-xl p-2.5 text-center" style={{ background: 'rgba(0,0,0,0.4)' }}>
            <p className="text-white font-black text-[13px]">{teamCount} · {l1Investors} bought</p>
            <p className="text-gray-500 text-[9px] mt-0.5">My Team</p>
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {[
            { icon: RechargeIcon, label: 'Recharge', path: '/recharge' },
            { icon: ArrowDownToLine, label: 'Withdraw', path: '/withdraw' },
            { icon: ListOrdered, label: 'Records', path: '/records' },
          ].map(action => {
            const Icon = action.icon;
            return (
              <button key={action.label} onClick={() => navigate(action.path)} className="flex flex-col items-center gap-1.5 py-2 rounded-xl" style={{ background: 'rgba(201,168,76,0.1)' }}>
                <Icon size={18} className="text-[#c9a84c]" />
                <span className="text-gray-400 text-[10px]">{action.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Task Center Banner - now shows real progress */}
      <button onClick={() => navigate('/tasks')} className="mx-4 mt-3 rounded-2xl overflow-hidden w-[calc(100%-2rem)]">
        <div className="relative">
          <img src="https://images.unsplash.com/photo-1603584173870-7f23fdae1b7a?w=480&h=100&fit=crop" alt="" className="w-full h-20 object-cover" />
          <div className="absolute inset-0 flex items-center justify-between px-4" style={{ background: 'rgba(0,0,0,0.6)' }}>
            <div>
              <p className="text-white font-bold text-base">Task Center</p>
              <p className="text-gray-300 text-xs">L1 Investors: {l1Investors} / 5 for Lv1 - Complete tasks and get bonuses</p>
            </div>
            <span className="text-[#c9a84c] text-sm font-semibold">GO now -&gt;</span>
          </div>
        </div>
      </button>

      {/* Menu Items */}
      <div className="mx-4 mt-3 rounded-2xl overflow-hidden" style={{ background: '#151515', border: '1px solid #2a2a2a' }}>
        {menuItems.map((item, i) => {
          const Icon = item.icon;
          return (
            <button key={item.label} onClick={() => navigate(item.path)} className="w-full flex items-center gap-3 px-4 py-4 transition-colors hover:bg-white/5" style={{ borderBottom: i < menuItems.length - 1 ? '1px solid #222' : 'none' }}>
              <div className="w-8 h-8 rounded-xl flex items-center justify-center" style={{ background: 'rgba(201,168,76,0.1)' }}>
                <Icon size={15} className="text-[#c9a84c]" />
              </div>
              <span className="flex-1 text-left text-gray-300 text-sm">{item.label}</span>
              <ChevronRight size={14} className="text-gray-600" />
            </button>
          );
        })}
      </div>

      {/* Sign Out */}
      <div className="mx-4 mt-3 mb-4">
        <button onClick={handleSignOut} className="w-full py-4 rounded-2xl font-bold text-black gold-gradient flex items-center justify-center gap-2">
          <LogOut size={16} />
          Sign Out
        </button>
      </div>
    </AppLayout>
  );
          }
