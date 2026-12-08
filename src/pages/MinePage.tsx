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

function cleanDigits(p: string): string {
  const d = String(p || '').replace(/\D/g, '');
  return d.startsWith('256') ? d.slice(3) : d.startsWith('0') ? d.slice(1) : d;
}

function phoneVariants(p: string): string[] {
  const c = cleanDigits(p);
  return c ? Array.from(new Set([p, c, `0${c}`, `256${c}`, `+256${c}`])) : [p].filter(Boolean);
}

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

      let latestUser = u;
      const noSyncUntil = Number(sessionStorage.getItem('legend_no_sync_until') || 0);
      if (Date.now() >= noSyncUntil) {
        try {
          const fresh = await getFreshBalanceFromSupabase(u.id, u.phone);
          if (fresh !== null && fresh !== Number(u.balance || 0)) {
            latestUser = { ...u, balance: fresh };
            saveUser(latestUser);
            localStorage.setItem('legend_user', JSON.stringify(latestUser));
            setUser(latestUser);
          }
        } catch (e) {
          console.log('Mine sync fail', e);
        }
      }
      setIsSyncing(false);
      await loadStats(latestUser);
    };
    syncBalance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate]);

  const loadStats = async (u: any) => {
    const phone = u?.phone || '';
    if (!phone && !u?.id) return;
    try {
      const variants = phoneVariants(phone);
      const ids = new Set<string>([String(u.id)]);

      const [{ data: puById }, { data: puRows }, { data: uRows }] = await Promise.all([
        u.id
          ? supabase
              .from('platform_users')
              .select('id,phone,balance,cumulative_income,total_commission')
              .eq('id', u.id)
              .maybeSingle()
          : { data: null },
        variants.length
          ? supabase
              .from('platform_users')
              .select('id,phone,balance,cumulative_income,total_commission')
              .in('phone', variants)
          : { data: [] },
        variants.length
          ? supabase
              .from('users')
              .select('id,phone,balance,cumulative_income')
              .in('phone', variants)
          : { data: [] },
      ]);

      const allPu = [puById, ...(puRows || [])].filter(Boolean);
      const allU = (uRows || []).filter(Boolean);
      allPu.forEach((r: any) => r?.id && ids.add(String(r.id)));
      allU.forEach((r: any) => r?.id && ids.add(String(r.id)));

      const puRow = allPu[0];
      const uRow = allU[0];

      const dbBalance = Math.max(
        Number(u.balance || 0),
        ...allPu.map((r: any) => Number(r?.balance || 0)),
        ...allU.map((r: any) => Number(r?.balance || 0))
      );

      const dbCumulative = Math.max(
        ...allPu.map((r: any) => Number(r?.cumulative_income || 0)),
        ...allU.map((r: any) => Number(r?.cumulative_income || 0)),
        0
      );

      // 2. Sum transactions across ALL matching user IDs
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

      let workingUser = { ...u, balance: dbBalance, cumulativeIncome: total };
      try {
        saveUser(workingUser);
        localStorage.setItem('legend_user', JSON.stringify(workingUser));
        localStorage.setItem('currentUser', JSON.stringify(workingUser));
        setUser(workingUser);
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
      const puCommTotal = Math.max(0, ...allPu.map((r: any) => Number(r?.total_commission || 0)));
      const savedDbComm = Math.max(tableCommTotal, puCommTotal);

      // 4. Team + Live Product Purchase Commissions (exact same logic as TeamPage)
      let members: any[] = [];
      for (const pVar of Array.from(new Set([puRow?.phone || phone, ...variants]))) {
        if (!pVar) continue;
        const { data: team } = await supabase.rpc('get_team_stats', { p_phone: pVar });
        if (team && team.length > 0) {
          members = team;
          break;
        }
      }
      setTeamCount(members.length);

      if (members.length === 0) {
        setReferralComm(savedDbComm);
        return;
      }

      const mIds = members.map((m: any) => String(m.member_id || m.id)).filter(Boolean);
      const mPhones = members.flatMap((m: any) => phoneVariants(m.member_phone)).filter(Boolean);

      const [byId, byPhone] = await Promise.all([
        mIds.length
          ? supabase
              .from('user_products')
              .select('id,user_id,price,purchase_price,amount,phone_number')
              .in('user_id', mIds)
              .limit(500)
          : { data: [] as any[] },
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
        const k = p.id ? String(p.id) : `${p.user_id}-${p.price}-${p.phone_number}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });

      const levelById = new Map<string, number>();
      const levelByPhone = new Map<string, number>();
      members.forEach((m: any) => {
        if (m.member_id) levelById.set(String(m.member_id), Number(m.level));
        if (m.id) levelById.set(String(m.id), Number(m.level));
        if (m.member_phone) {
          phoneVariants(m.member_phone).forEach((v) => levelByPhone.set(v, Number(m.level)));
        }
      });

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

      const finalComm = Math.max(totalComm, savedDbComm);
      setReferralComm(finalComm);
      setL1Investors(l1Buyers.size);

      // Sync any uncredited commission into Balance & Cumulative Income
      if (puRow?.id && finalComm > puCommTotal) {
        const diff = finalComm - puCommTotal;
        const freshBal = dbBalance + diff;
        const freshCum = total + diff;

        await supabase
          .from('platform_users')
          .update({
            balance: freshBal,
            cumulative_income: freshCum,
            total_commission: finalComm,
          })
          .eq('id', puRow.id);

        if (uRow?.id) {
          await supabase
            .from('users')
            .update({
              balance: freshBal,
              cumulative_income: freshCum,
            })
            .eq('id', uRow.id);
        }

        await supabase.from('transactions').insert({
          user_id: puRow.id,
          type: 'referral',
          amount: diff,
          description: `Referral commission credited (+${formatUGX(diff)})`,
          status: 'completed',
        });

        setCumulative(freshCum);
        workingUser = { ...workingUser, balance: freshBal, cumulativeIncome: freshCum };
        saveUser(workingUser);
        localStorage.setItem('legend_user', JSON.stringify(workingUser));
        localStorage.setItem('currentUser', JSON.stringify(workingUser));
        setUser(workingUser);
      }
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
              {teamCount} - {l1Investors} bought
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
