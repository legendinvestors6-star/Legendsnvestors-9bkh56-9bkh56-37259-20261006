import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { CreditCard, ArrowDownToLine, Calendar, CheckSquare, ChevronRight, Bell, Clock, TrendingUp, Users } from 'lucide-react';
import AppLayout from '@/components/layout/AppLayout';
import MessageNotification from '@/components/features/MessageNotification';
import { getCurrentUser, getUserProducts, getNextPayoutMs, formatUGX, getFreshBalanceFromSupabase } from '@/lib/storage';
import { supabase } from '@/lib/supabase';
import { PRODUCTS } from '@/constants/products';
import { toast } from 'sonner';
import heroBanner from '@/assets/hero-banner.jpg';

const GAME_IMAGES = [
  'https://images.unsplash.com/photo-1603584173870-7f23fdae1b7a?w=200&h=150&fit=crop',
  'https://images.unsplash.com/photo-1544636331-e26879cd4d9b?w=200&h=150&fit=crop',
  'https://images.unsplash.com/photo-1533473359331-0135ef1b58bf?w=200&h=150&fit=crop',
  'https://images.unsplash.com/photo-1503376780353-7e6692767b70?w=200&h=150&fit=crop',
];

function formatCountdown(ms: number): string {
  if (ms <= 0) return '00:00:00';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600).toString().padStart(2, '0');
  const m = Math.floor((totalSec % 3600) / 60).toString().padStart(2, '0');
  const s = (totalSec % 60).toString().padStart(2, '0');
  return `${h}:${m}:${s}`;
}

export default function HomePage() {
  const navigate = useNavigate();
  const [showNotification, setShowNotification] = useState(false);
  const [currentUser, setCurrentUser] = useState(getCurrentUser());
  const [userProducts, setUserProducts] = useState<any[]>([]);
  const [nextPayoutMs, setNextPayoutMs] = useState(0);
  const [referralCommission, setReferralCommission] = useState(0);
  const [teamCount, setTeamCount] = useState(0);
  const [cumulativeIncome, setCumulativeIncome] = useState(0);
  const prevBalanceRef = useRef<number | null>(null);

  const getPhoneVariants = (rawPhone: string): string[] => {
    const digits = String(rawPhone || '').replace(/\D/g, '');
    const core = digits.startsWith('256')
      ? digits.slice(3)
      : digits.startsWith('0')
      ? digits.slice(1)
      : digits;
    if (!core) return [rawPhone].filter(Boolean);
    return Array.from(new Set([rawPhone, core, `0${core}`, `256${core}`, `+256${core}`]));
  };

  const syncBalance = async (userId: string, phone: string) => {
    try {
      const cur = getCurrentUser();
      if (!cur) return null;
      const variants = getPhoneVariants(phone);

      let fresh = await getFreshBalanceFromSupabase(userId, phone);

      if (fresh === null || fresh === 0) {
        const [{ data: pu }, { data: u }] = await Promise.all([
          supabase.from('platform_users').select('balance').in('phone', variants).limit(1).maybeSingle(),
          supabase.from('users').select('balance').in('phone', variants).limit(1).maybeSingle(),
        ]);
        const dbBal = Math.max(Number(pu?.balance || 0), Number(u?.balance || 0));
        if (dbBal > 0 || fresh === null) fresh = dbBal;
      }

      if (fresh !== null && fresh !== Number(cur.balance || 0)) {
        const updated = { ...cur, balance: fresh };
        localStorage.setItem('legend_user', JSON.stringify(updated));
        setCurrentUser(updated);
        try {
          const users = JSON.parse(localStorage.getItem('legend_users') || '[]');
          const idx = users.findIndex((u: any) => u.id === userId || variants.includes(u.phone));
          if (idx !== -1) {
            users[idx].balance = fresh;
            localStorage.setItem('legend_users', JSON.stringify(users));
          }
        } catch {}
        return fresh;
      }
      return fresh;
    } catch (e) {
      console.error('Sync failed', e);
    }
    return null;
  };

  const loadEarnings = async (userId: string, phone: string) => {
    try {
      const variants = getPhoneVariants(phone);
      const ids = new Set<string>([String(userId)]);

      const [{ data: puRows }, { data: uRows }] = await Promise.all([
        supabase.from('platform_users').select('id,phone,balance,cumulative_income,total_commission').in('phone', variants),
        supabase.from('users').select('id,phone,balance,cumulative_income').in('phone', variants),
      ]);

      const puRow = (puRows || [])[0];
      const uRow = (uRows || [])[0];
      (puRows || []).forEach((r: any) => r?.id && ids.add(String(r.id)));
      (uRows || []).forEach((r: any) => r?.id && ids.add(String(r.id)));

      const dbBalance = Math.max(Number(puRow?.balance || 0), Number(uRow?.balance || 0));
      if (dbBalance > 0) {
        setCurrentUser((prev: any) => {
          if (!prev) return prev;
          const updated = { ...prev, balance: dbBalance };
          try { localStorage.setItem('legend_user', JSON.stringify(updated)); } catch {}
          return updated;
        });
      }

      // 1. Load user's own active products directly from Supabase
      const [dbProdById, dbProdByPhone] = await Promise.all([
        supabase.from('user_products').select('*').in('user_id', [...ids]),
        supabase.from('user_products').select('*').in('phone_number', variants),
      ]);

      const localProds = getUserProducts(userId) || [];
      const mergedMap = new Map<string, any>();

      [...(dbProdById.data || []), ...(dbProdByPhone.data || [])].forEach((p: any) => {
        const key = String(p.id || `${p.product_id}-${p.purchase_date}`);
        mergedMap.set(key, {
          ...p,
          userId: p.user_id || userId,
          productId: p.product_id ?? p.productId,
          dailyIncome: p.daily_income ?? p.dailyIncome,
          purchasedAt: p.purchase_date ?? p.purchasedAt,
          endDate: p.end_date ?? p.endDate,
          lastIncomeAt: p.last_income_at ?? p.lastIncomeAt,
          status: p.status || 'active',
        });
      });

      localProds.forEach((p: any) => {
        const key = String(p.id || `${p.productId}-${p.purchasedAt}`);
        if (!mergedMap.has(key)) mergedMap.set(key, p);
      });

      const allUserProducts = Array.from(mergedMap.values());
      setUserProducts(allUserProducts);

      if (allUserProducts.length > 0) {
        try {
          const existingAll = JSON.parse(localStorage.getItem('legend_user_products') || '[]');
          const others = existingAll.filter((p: any) => !ids.has(String(p.userId || p.user_id)));
          localStorage.setItem('legend_user_products', JSON.stringify([...others, ...allUserProducts]));
        } catch {}
      }

      // 2. Saved Referral Commissions from DB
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

      // 3. Team + Live Product Purchase Commissions (try all phone formats)
      let members: any[] = [];
      for (const pVar of variants) {
        const { data: team } = await supabase.rpc('get_team_stats', { p_phone: pVar });
        if (team && team.length > 0) {
          members = team;
          break;
        }
      }
      setTeamCount(members.length);

      let liveRefComm = 0;
      if (members.length > 0) {
        const mIds = members.map((m: any) => String(m.member_id || m.id)).filter(Boolean);
        const mPhones = members.flatMap((m: any) => getPhoneVariants(m.member_phone)).filter(Boolean);
        const [byId, byPhone] = await Promise.all([
          mIds.length
            ? supabase.from('user_products').select('id,user_id,price,purchase_price,amount,phone_number').in('user_id', mIds).limit(500)
            : { data: [] as any[] },
          mPhones.length
            ? supabase.from('user_products').select('id,user_id,price,purchase_price,amount,phone_number').in('phone_number', mPhones).limit(500)
            : { data: [] as any[] },
        ]);
        const all = [...(byId.data || []), ...(byPhone.data || [])];
        const seen = new Set();
        const uniq = all.filter((p: any) => {
          const k = String(p.id || `${p.user_id}-${p.price}-${p.phone_number}`);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        const levelById = new Map(members.map((m: any) => [String(m.member_id || m.id), Number(m.level)]));
        const levelByPhone = new Map<string, number>();
        members.forEach((m: any) => {
          getPhoneVariants(m.member_phone).forEach((v) => levelByPhone.set(v, Number(m.level)));
        });
        const RATES: Record<number, number> = { 1: 0.27, 2: 0.02, 3: 0.01 };
        uniq.forEach((p: any) => {
          const amt = Number(p.price || p.purchase_price || p.amount || 0);
          let lvl = levelById.get(String(p.user_id));
          if (!lvl && p.phone_number) lvl = levelByPhone.get(String(p.phone_number));
          if (lvl) liveRefComm += Math.floor(amt * (RATES[lvl] || 0));
        });
      }

      setReferralCommission(Math.max(liveRefComm, savedDbComm));

      // 4. Cumulative income from DB + transactions across BOTH user IDs
      const dbCumulative = Math.max(
        Number(puRow?.cumulative_income || 0),
        Number(uRow?.cumulative_income || 0)
      );
      const { data: txs } = await supabase
        .from('transactions')
        .select('type,amount')
        .in('user_id', [...ids])
        .limit(500);

      const INCOME_TYPES = ['daily_income', 'gift', 'bonus', 'referral', 'checkin', 'income', 'daily', 'task', 'commission'];
      let txTotal = 0;
      (txs || []).forEach((t: any) => {
        const ty = String(t.type || '').toLowerCase();
        if (INCOME_TYPES.includes(ty)) txTotal += Number(t.amount || 0);
      });

      const total = Math.max(dbCumulative, txTotal);
      setCumulativeIncome(total);
      setCurrentUser((prev: any) => (prev ? { ...prev, cumulativeIncome: total } : prev));
      try {
        const cur = getCurrentUser();
        if (cur) {
          const updated = { ...cur, cumulativeIncome: total };
          localStorage.setItem('legend_user', JSON.stringify(updated));
          localStorage.setItem('currentUser', JSON.stringify(updated));
        }
      } catch {}
    } catch (e) {
      console.error('loadEarnings failed', e);
    }
  };

  useEffect(() => {
    const shown = sessionStorage.getItem('legend_notification_shown');
    if (!shown) { setShowNotification(true); sessionStorage.setItem('legend_notification_shown', '1'); }
  }, []);

  useEffect(() => {
    const load = async () => {
      let user = getCurrentUser();
      if (!user) { navigate('/login'); return; }
      const syncedBal = await syncBalance(user.id, user.phone);
      if (syncedBal !== null) user = { ...user, balance: syncedBal };
      if (prevBalanceRef.current === null) prevBalanceRef.current = user.balance;
      setCurrentUser(user);

      // Load local products immediately so UI doesn't flash 0 while DB loads
      setUserProducts(getUserProducts(user.id));

      // Load fresh products, team, commissions & cumulative income from Supabase
      await loadEarnings(user.id, user.phone);

            try {
        // SYNC any local-only products to DB
        const localProducts = JSON.parse(localStorage.getItem('legend_user_products') || '[]')
          .filter((p: any) => (p.userId === user.id || p.user_id === user.id) && p.status === 'active');
        for (const p of localProducts) {
          try {
            const { data: existing } = await supabase.from('user_products')
              .select('id').eq('user_id', user.id).eq('product_id', p.productId ?? p.product_id).maybeSingle();
            if (!existing) {
              await supabase.from('user_products').insert({
                user_id: user.id,
                product_id: p.productId ?? p.product_id,
                price: p.price,
                daily_income: p.dailyIncome ?? p.daily_income,
                purchase_date: p.purchasedAt || p.purchaseDate || p.purchase_date || new Date().toISOString(),
                end_date: p.endDate || p.end_date,
                status: 'active',
                last_income_at: p.lastIncomeAt || p.last_income_at || p.purchasedAt || p.purchaseDate || new Date().toISOString(),
              });
            }
          } catch (e) { console.error('Product sync failed', e); }
        }

        // CLAIM daily income from DB
        const { data, error } = await supabase.rpc('claim_daily_income', { p_user_id: user.id });
        if (error) console.error('claim_daily_income error', error);
        if (!error && data?.credited > 0) {
          toast.success(`Daily income credited: +${formatUGX(data.credited)}`, { duration: 6000, icon: '💰' });
          const freshBal = await getFreshBalanceFromSupabase(user.id, user.phone);
          const freshUser = getCurrentUser();
          const updated = {
            ...freshUser,
            balance: freshBal ?? ((freshUser?.balance || user.balance || 0) + data.credited),
            cumulativeIncome: (freshUser?.cumulativeIncome || user.cumulativeIncome || 0) + data.credited,
          };
          localStorage.setItem('legend_user', JSON.stringify(updated));
          setCurrentUser(updated);
          setCumulativeIncome(prev => prev + data.credited);
          const allLocal = JSON.parse(localStorage.getItem('legend_user_products') || '[]');
          const updatedLocal = allLocal.map((p: any) => (p.userId === user.id ? { ...p, lastIncomeAt: new Date().toISOString() } : p));
          localStorage.setItem('legend_user_products', JSON.stringify(updatedLocal));
          await loadEarnings(user.id, user.phone);
        }
        const fresh = getCurrentUser();
        setCurrentUser(fresh);
        setNextPayoutMs(getNextPayoutMs(fresh?.id || user.id));
      } catch (error) { console.error('HomePage load error:', error); }
    };
    load();
    const interval = setInterval(() => { const u = getCurrentUser(); if (u) syncBalance(u.id, u.phone); }, 3000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate]);

  useEffect(() => {
    const user = getCurrentUser();
    if (!user) return;
    const interval = setInterval(() => { setNextPayoutMs(getNextPayoutMs(user.id)); }, 1000);
    return () => clearInterval(interval);
  }, [userProducts]);

  if (!currentUser) return null;

  const activeProducts = userProducts.filter((p: any) => (p.status || 'active') === 'active');
  const dailyTotal = activeProducts.reduce((sum, up: any) => { const def = PRODUCTS.find((p) => p.id === (up.productId ?? up.product_id)); return sum + (def?.dailyIncome || up.dailyIncome || up.daily_income || 0); }, 0);

  const quickActions = [
    { icon: CreditCard, label: 'Recharge', path: '/recharge', color: '#c9a84c' },
    { icon: ArrowDownToLine, label: 'Withdraw', path: '/withdraw', color: '#c9a84c' },
    { icon: Calendar, label: 'Check In', path: '/checkin', color: '#c9a84c' },
    { icon: CheckSquare, label: 'Tasks', path: '/tasks', color: '#c9a84c' },
  ];

  return (
    <AppLayout>
      {showNotification && <MessageNotification onClose={() => setShowNotification(false)} />}

      <div className="flex justify-end px-4 pt-3">
        <button onClick={() => setShowNotification(true)} className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: '#1a1a1a', border: '1px solid #2a2a2a' }}>
          <Bell size={16} className="text-[#c9a84c]" />
        </button>
      </div>

      <div className="relative mx-4 mt-2 rounded-2xl overflow-hidden">
        <img src={heroBanner} alt="Legend Investors" className="w-full h-44 object-cover" />
        <div className="absolute inset-0 flex items-end p-4" style={{ background: 'linear-gradient(to top, rgba(0,0,0,0.85) 0%, transparent 60%)' }}>
          <div><p className="text-gray-400 text-xs">Enter</p><h2 className="text-white text-3xl font-black">A New World</h2></div>
        </div>
        <div className="absolute top-3 right-3 px-2 py-1 rounded-full text-[10px] font-bold text-black gold-gradient">LEGEND</div>
      </div>

      {activeProducts.length > 0 && (
        <div className="mx-4 mt-3 rounded-2xl p-3 flex items-center justify-between" style={{ background: 'linear-gradient(135deg, #1a1100, #2d1f00)', border: '1px solid rgba(201,168,76,0.35)' }}>
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl flex items-center justify-center gold-gradient"><Clock size={15} className="text-black" /></div>
            <div><p className="text-[#c9a84c] text-xs font-semibold">Next Income Payout</p><p className="text-gray-500 text-[10px]">{activeProducts.length} product(s) - <span className="text-green-400 font-semibold">+{formatUGX(dailyTotal)}/day</span></p></div>
          </div>
          <div className="text-right">
            {nextPayoutMs <= 0 ? <div className="px-3 py-1.5 rounded-xl text-xs font-bold text-black gold-gradient flex items-center gap-1"><TrendingUp size={12} /> Crediting...</div> : <div className="px-3 py-1.5 rounded-xl" style={{ background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(201,168,76,0.3)' }}><p className="text-[#c9a84c] font-black text-base tabular-nums">{formatCountdown(nextPayoutMs)}</p><p className="text-[9px] text-gray-500 text-center">after 24hrs</p></div>}
          </div>
        </div>
      )}

      {/* Referral / Team summary */}
      <div onClick={() => navigate('/team')} className="mx-4 mt-3 rounded-2xl p-4 flex items-center justify-between cursor-pointer" style={{ background: '#151515', border: '1px solid #2a2a2a' }}>
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center gold-gradient"><Users size={17} className="text-black" /></div>
          <div>
            <p className="text-white text-sm font-bold">My Team - {teamCount} members</p>
            <p className="text-gray-500 text-[11px]">Referral commission only when friend buys a product</p>
          </div>
        </div>
        <div className="text-right">
          <p className="text-[#c9a84c] font-black text-sm">{formatUGX(referralCommission)}</p>
          <p className="text-gray-500 text-[10px] flex items-center justify-end gap-0.5">View <ChevronRight size={10} /></p>
        </div>
      </div>

      <div className="mx-4 mt-3 rounded-2xl p-4" style={{ background: '#151515', border: '1px solid #2a2a2a' }}>
        <div className="grid grid-cols-3 gap-2 mb-4">
          {[
            { label: 'My Balance', value: formatUGX(currentUser.balance), img: 'https://unsplash.com', path: '/records' },
            { label: 'Cumulative Income', value: formatUGX(cumulativeIncome || currentUser.cumulativeIncome || 0), img: 'https://unsplash.com', path: '/records' },
            { label: 'Customer Service >', value: '', img: 'https://unsplash.com', path: '/customer-service', isService: true },
          ].map((item, i) => (
            <button key={i} onClick={() => navigate(item.path)} className="rounded-xl overflow-hidden text-left" style={{ border: '1px solid #2a2a2a' }}>
              <img src={item.img} alt="" className="w-full h-14 object-cover" />
              {item.isService ? <div className="p-2 text-center" style={{ background: '#1a1a1a' }}><p className="text-[#c9a84c] text-[10px] font-medium">{item.label}</p></div> : <div className="p-2 text-center" style={{ background: '#1a1a1a' }}><p className="text-white font-bold text-[10px]">{item.value}</p><p className="text-[#c9a84c] text-[9px] mt-0.5">{item.label}</p></div>}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-4 gap-2">
          {quickActions.map(action => {
            const Icon = action.icon;
            return <button key={action.label} onClick={() => navigate(action.path)} className="flex flex-col items-center gap-1.5 p-2 rounded-xl" style={{ background: '#1e1e1e' }}><div className="w-10 h-10 rounded-xl flex items-center justify-center gold-gradient"><Icon size={17} className="text-black" /></div><span className="text-[9px] text-gray-400 font-medium">{action.label}</span></button>;
          })}
        </div>
      </div>

      <div className="px-4 mt-4">
        <h3 className="font-bold text-white text-sm mb-3 flex items-center gap-2"><span className="w-1 h-4 gold-gradient rounded-full inline-block" />BMW Games for All</h3>
        <div className="grid grid-cols-4 gap-2">{GAME_IMAGES.map((img, i) => <div key={i} className="rounded-xl overflow-hidden aspect-square" style={{ border: '1px solid #2a2a2a' }}><img src={img} alt={`BMW game ${i + 1}`} className="w-full h-full object-cover" /></div>)}</div>
      </div>

      <div className="px-4 mt-4">
        <div className="rounded-2xl p-4" style={{ background: '#151515', border: '1px solid #2a2a2a' }}>
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-bold text-white text-sm flex items-center gap-2"><span className="w-1 h-4 gold-gradient rounded-full inline-block" />Product Center</h3>
            <button onClick={() => navigate('/product')} className="flex items-center text-[#c9a84c] text-xs">View All <ChevronRight size={12} /></button>
          </div>
          <div className="grid grid-cols-2 gap-3 mb-3">
            <div className="rounded-xl p-3 text-center" style={{ background: 'rgba(201,168,76,0.1)', border: '1px solid rgba(201,168,76,0.2)' }}><p className="text-2xl font-black text-[#c9a84c]">{activeProducts.length}</p><p className="text-gray-500 text-xs">My Products</p></div>
            <div className="rounded-xl p-3 text-center" style={{ background: 'rgba(201,168,76,0.1)', border: '1px solid rgba(201,168,76,0.2)' }}><p className="text-base font-black text-[#c9a84c]">{formatUGX(referralCommission)}</p><p className="text-gray-500 text-xs">Referral Commission</p></div>
          </div>
          <div className="space-y-2">
            {PRODUCTS.slice(0, 3).map(product => (
              <div key={product.id} className="flex items-center justify-between p-3 rounded-xl" style={{ background: '#1e1e1e', border: '1px solid #2a2a2a' }}>
                <div><div className="flex items-center gap-1.5 mb-0.5"><span className="text-[9px] font-bold text-black px-1.5 py-0.5 rounded gold-gradient">VIP{product.vip}</span><p className="text-white text-xs font-semibold">Legend One BMW</p></div><p className="text-[#c9a84c] font-bold text-sm">{formatUGX(product.price)}</p></div>
                <button onClick={() => navigate('/product')} className="text-[10px] font-bold text-black px-3 py-1.5 rounded-xl gold-gradient">BUY NOW</button>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="h-4" />
    </AppLayout>
  );
}

