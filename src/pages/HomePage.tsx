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

  const syncBalance = async (userId: string, phone: string) => {
    try {
      const cur = getCurrentUser();
      if (!cur) return null;
      const fresh = await getFreshBalanceFromSupabase(userId, phone);
      if (fresh !== null && fresh !== Number(cur.balance || 0)) {
        const raw = localStorage.getItem('legend_user');
        if (raw) {
          const obj = JSON.parse(raw);
          obj.balance = fresh;
          localStorage.setItem('legend_user', JSON.stringify(obj));
          setCurrentUser(obj);
        }
        try {
          const users = JSON.parse(localStorage.getItem('legend_users') || '[]');
          const idx = users.findIndex((u: any) => u.id === userId || u.phone === phone);
          if (idx !== -1) { users[idx].balance = fresh; localStorage.setItem('legend_users', JSON.stringify(users)); }
        } catch {}
        return fresh;
      }
    } catch (e) { console.error('Sync failed', e); }
    return null;
  };

  const loadEarnings = async (userId: string, phone: string) => {
    try {
      // Collect BOTH user IDs (users.id and platform_users.id can differ)
      const ids = new Set<string>([String(userId)]);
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

      // ✅ 1. Load user's own active products directly from Supabase (not just localStorage!)
      const [dbProdById, dbProdByPhone] = await Promise.all([
        supabase.from('user_products').select('*').in('user_id', [...ids]),
        phone
          ? supabase.from('user_products').select('*').eq('phone_number', phone)
          : { data: [] as any[] },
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

      // Keep localStorage updated with DB products so countdown & other pages stay in sync
      if (allUserProducts.length > 0) {
        try {
          const existingAll = JSON.parse(localStorage.getItem('legend_user_products') || '[]');
          const others = existingAll.filter((p: any) => !ids.has(String(p.userId || p.user_id)));
          localStorage.setItem('legend_user_products', JSON.stringify([...others, ...allUserProducts]));
        } catch {}
      }

      // ✅ 2. Saved Referral Commissions from DB (commissions table + platform_users.total_commission)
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

      // ✅ 3. Team + Live Product Purchase Commissions
      const { data: team } = await supabase.rpc('get_team_stats', { p_phone: phone });
      const members = team || [];
      setTeamCount(members.length);

      let liveRefComm = 0;
      if (members.length > 0) {
        const mIds = members.map((m: any) => String(m.member_id || m.id)).filter(Boolean);
        const mPhones = members.map((m: any) => m.member_phone).filter(Boolean);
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
        const levelByPhone = new Map(members.map((m: any) => [String(m.member_phone), Number(m.level)]));
        const RATES: Record<number, number> = { 1: 0.27, 2: 0.02, 3: 0.01 };
        uniq.forEach((p: any) => {
          const amt = Number(p.price || p.purchase_price || p.amount || 0);
          let lvl = levelById.get(String(p.user_id));
          if (!lvl && p.phone_number) lvl = levelByPhone.get(String(p.phone_number));
          if (lvl) liveRefComm += Math.floor(amt * (RATES[lvl] || 0));
        });
      }

      setReferralCommission(Math.max(liveRefComm, savedDbComm));

      // ✅ 4. Cumulative income from DB + transactions across BOTH user IDs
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
