import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Info,
  Shield,
  ListOrdered,
  Headphones,
  CreditCard,
  Gift,
  LogOut,
  ChevronRight,
  CreditCard as RechargeIcon,
  ArrowDownToLine,
  Activity,
  TrendingUp,
  UserCircle,
  Users,
} from 'lucide-react';
import AppLayout from '@/components/layout/AppLayout';
import {
  getCurrentUser,
  setCurrentUser as saveUser,
  formatUGX,
  getFreshBalanceFromSupabase,
} from '@/lib/storage';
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
      if (!u) {
        navigate('/');
        return;
      }

      const noSyncUntil = Number(sessionStorage.getItem('legend_no_sync_until') || 0);
      if (Date.now() < noSyncUntil) {
        setIsSyncing(false);
        loadStats(u);
        return;
      }

      try {
        const fresh = await getFreshBalanceFromSupabase(u.id, u.phone);
        if (fresh !== null && fresh !== Number(u.balance || 0)) {
          const updated = { ...u, balance: fresh };
          saveUser(updated);
          localStorage.setItem('legend_user', JSON.stringify(updated));
          setUser(updated);
        }
      } catch (e) {
        console.log('Mine sync fail', e);
      }
      setIsSyncing(false);
      loadStats(u);
    };
    syncBalance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate]);

  const loadStats = async (u: any) => {
    const phone = u?.phone || '';
    if (!phone) return;
    try {
      // 1. Cumulative Income from DB (single source of truth)
      const ids = new Set<string>([String(u.id)]);
      const { data: puRow } = await supabase
        .from('platform_users')
        .select('id,cumulative_income,total_commission')
        .eq('phone', phone)
        .maybeSingle();
      const { data: uRow } = await supabase
        .from('users')
        .select('id,cumulative_income')
        .eq('phone', phone)
        .maybeSingle();

      if (puRow?.id) ids.add(String(puRow.id));
      if (uRow?.id) ids.add(String(uRow.id));

      const dbCumulative = Math.max(
        Number(puRow?.cumulative_income || 0),
        Number(uRow?.cumulative_income || 0)
      );

      // 2. Also sum transactions across BOTH ids with ALL income types
      const { data: txs } = await supabase
        .from('transactions')
        .select('type,amount')
        .in('user_id', [...ids])
        .limit(500);

      const INCOME_TYPES = [
        'daily_income',
        'gift',
        'bonus',
        'referral',
        'checkin',
        'income',
        'daily',
        'task',
        'commission',
      ];
      let txTotal = 0;
      (txs || []).forEach((t: any) => {
        if (INCOME_TYPES.includes(String(t.type || '').toLowerCase())) {
          txTotal += Number(t.amount || 0);
        }
      });

      const total = Math.max(dbCumulative, txTotal);
      setCumulative(total);

      try {
        const updated = { ...u, cumulativeIncome: total };
        saveUser(updated);
        localStorage.setItem('legend_user', JSON.stringify(updated));
        localStorage.setItem('currentUser', JSON.stringify(updated));
        setUser(updated);
      } catch {}

      // 3. Saved Referral Commissions from DB
      const { data: commRows } = await supabase
        .from('commissions')
        .select('amount')
        .in('user_id', [...ids]);

      const tableCommTotal = (commRows || []).reduce(
        (sum: number, r: any) => sum + Number(r.amount || 0),
        0
      );
      const puCommTotal = Number(puRow?.total_commission || 0);
      const savedDbComm = Math.max(tableCommTotal, puCommTotal);

      // 4. Team + Live Product Purchase Commissions
      const { data: team } = await supabase.rpc('get_team_stats', { p_phone: phone });
      const members = team || [];
      setTeamCount(members.length);

      if (members.length === 0) {
        setReferralComm(savedDbComm);
        return;
      }

      const mIds = members.map((m: any) => String(m.member_id || m.id)).filter(Boolean);
      const mPhones = members.map((m: any) => m.member_phone).filter(Boolean);

      const [byId, byPhone] = await Promise.all([
        supabase
          .from('user_products')
          .select('id,user_id,price,purchase_price,amount,phone_number')
          .in('user_id', mIds)
          .limit(500),
        mPhones.length
          ? supabase
              .from('user_products')
              .select('id,user_id,price,purchase_price,amount,phone_number')
              .in('phone_number', mPhones)
              .limit(500)
          : { data: [] as any[] },
      ]);

      const all = [...(byId.data || []), ...(byPhone.data || [])];
      const seen = new Set();
      const uniq = all.filter((p: any) => {
        const k = String(p.id || `${p.user_id}-${p.price}`);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });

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

      setReferralComm(Math.max(totalComm, savedDbComm));
      setL1Investors(l1Buyers.size);
    } catch (e) {
      console.error(e);
    }
  };

  if (!currentUser) {
    navigate('/');
    return null;
  }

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
      <div
        className="mx-4 mt-4 rounded-2xl p-5"
        style={{
          background: 'linear-gradient(135deg, #1a1400, #2a2000)',
          border: '1px solid rgba(201,168,76,0.3)',
        }}
      >
        <div className="flex items-center gap-3 mb-4">
          <div
            className="w-14 h-14 rounded-full flex items-center justify-center"
            style={{
              background: 'rgba(201,168,76,0.15)',
              border: '2px solid #c9a84c',
            }}
          >
            <div className="flex flex-col gap-0.5">
              <div className="w-4 h-0.5 bg-[#c9a84c] rounded-full" />
              <div className="w-4 h-0.5 bg-[#c9a84c] rounded-full" />
              <div className="w-4 h-0.5 bg-[#c9a84c] rounded-full" />
            </div>
          </div>
          <div>
            <p className="text-white font-bold">{currentUser.phone}</p>
            <div className="flex items-center gap-1.5 mt-1">
              <span className="text-[10px] font-bold text-black px-2 py-0.5 rounded-full gold-gradient">
                Lv{currentUser.level || 1}
              </span>
              <span className="text-gray-500 text-xs">Referral: {referralCode}</span>
            </div>
          </div>
        </div>

        <div className="mb-3">
          <p className="text-gray-500 text-xs mb-1">
            Balance {isSyncing ? '(syncing...)' : ''}
          </p>
          <p className="text-[#c9a84c] text-3xl font-black">
            {formatUGX(currentUser.balance)}
          </p>
        </div>

        {/* Cumulative + Referral + Team - matches Home */}
        <div className="grid grid-cols-3 gap-2 mb-3">
          <button
            onClick={() => navigate('/records')}
            className="rounded-xl p-2.5 text-center"
            style={{ background: 'rgba(0,0,0,0.4)' }}
          >
            <p className="text-white font-black text-[13px]">{formatUGX(cumulative)}</p>
            <p className="text-gray-500 text-[9px] mt-0.5">Cumulative Income</p>
          </button>
          <button
            onClick={() => navigate('/team')}
            className="rounded-xl p-2.5 text-center"
            style={{ background: 'rgba(0,0,0,0.4)' }}
          >
            <p className="text-[#c9a84c] font-black text-[13px]">{formatUGX(referralComm)}</p>
            <p className="text-gray-500 text-[9px] mt-0.5">Referral Commission</p>
          </button>
          <button
            onClick={() => navigate('/team')}
            className="rounded-xl p-2.5 text-center"
            style={{ background: 'rgba(0,0,0,0.4)' }}
          >
            <p className="text-white font-black text-[13px]">
              {teamCount} · {l1Investors} bought
            </p>
            <p className="text-gray-500 text-[9px] mt-0.5">My Team</p>
          </button>

        </div>

        {/* Recharge & Withdraw Buttons */}
        <div className="grid grid-cols-2 gap-3 mt-4">
          <button
            onClick={() => navigate('/recharge')}
            className="flex items-center justify-center gap-2 py-3 rounded-xl font-bold text-black text-sm gold-gradient"
          >
            <RechargeIcon className="w-4 h-4" />
            Recharge
          </button>
          <button
            onClick={() => navigate('/withdraw')}
            className="flex items-center justify-center gap-2 py-3 rounded-xl font-bold text-[#c9a84c] text-sm"
            style={{
              background: 'rgba(201,168,76,0.12)',
              border: '1px solid rgba(201,168,76,0.35)',
            }}
          >
            <ArrowDownToLine className="w-4 h-4" />
            Withdraw
          </button>
        </div>
      </div>

      {/* Menu List */}
      <div
        className="mx-4 mt-4 rounded-2xl overflow-hidden"
        style={{
          background: '#141414',
          border: '1px solid rgba(255,255,255,0.06)',
        }}
      >
        {menuItems.map((item, idx) => {
          const Icon = item.icon;
          return (
            <button
              key={item.path}
              onClick={() => navigate(item.path)}
              className={`w-full flex items-center justify-between px-4 py-3.5 text-left hover:bg-white/5 transition-colors ${
                idx !== menuItems.length - 1 ? 'border-b border-white/5' : ''
              }`}
            >
              <div className="flex items-center gap-3">
                <div
                  className="w-8 h-8 rounded-lg flex items-center justify-center"
                  style={{ background: 'rgba(201,168,76,0.12)' }}
                >
                  <Icon className="w-4 h-4 text-[#c9a84c]" />
                </div>
                <span className="text-gray-200 text-sm font-medium">
                  {item.label}
                </span>
              </div>
              <ChevronRight className="w-4 h-4 text-gray-500" />
            </button>
          );
        })}
      </div>

      {/* Sign Out Button */}
      <div className="mx-4 mt-4 mb-24">
        <button
          onClick={handleSignOut}
          className="w-full flex items-center justify-center gap-2 py-3.5 rounded-2xl font-bold text-red-400 text-sm"
          style={{
            background: 'rgba(239,68,68,0.08)',
            border: '1px solid rgba(239,68,68,0.2)',
          }}
        >
          <LogOut className="w-4 h-4" />
          Sign Out
        </button>
      </div>
    </AppLayout>
  );
}
