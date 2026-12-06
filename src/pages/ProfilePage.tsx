import { useState, useEffect } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell
} from 'recharts';
import { useNavigate } from 'react-router-dom';
import {
  ChevronLeft, Lock, Eye, EyeOff, CheckCircle, TrendingUp, ArrowDownToLine,
  Package, Users, CreditCard, ShieldCheck
} from 'lucide-react';
import { toast } from 'sonner';
import {
  getCurrentUser,
  updateUser,
  getRechargeOrders,
  getWithdrawOrders,
  getUserProducts,
  getTeamCommissions,
  formatUGX
} from '@/lib/storage';
import { supabase } from '@/lib/supabase';

type ProfileStats = {
  totalDeposited: number;
  totalWithdrawn: number;
  activeProductsCount: number;
  expiredProductsCount: number;
  totalReferralEarnings: number;
  totalProducts: number;
  pendingWithdrawals: number;
};

export default function ProfilePage() {
  const navigate = useNavigate();
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [chartData, setChartData] = useState<any[]>([]);
  const [stats, setStats] = useState<ProfileStats>({
    totalDeposited: 0,
    totalWithdrawn: 0,
    activeProductsCount: 0,
    expiredProductsCount: 0,
    totalReferralEarnings: 0,
    totalProducts: 0,
    pendingWithdrawals: 0,
  });

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showOld, setShowOld] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const load = async () => {
      const user = getCurrentUser();
      if (!user) {
        navigate('/login');
        return;
      }

      try {
        // 1. Fresh user from DB - NOT localStorage stale value
        // Try platform_users first (app reads this), fallback to users
        let dbUser: any = null;
        const { data: pu } = await supabase
          .from('platform_users')
          .select('*')
          .eq('phone', user.phone)
          .maybeSingle();
        if (pu) dbUser = pu;
        else {
          const { data: u } = await supabase
            .from('users')
            .select('*')
            .eq('phone', user.phone)
            .maybeSingle();
          if (u) dbUser = u;
        }

        const raw = dbUser || user;
        const mapped = {
          ...user,
          ...raw,
          id: raw.id || user.id,
          phone: raw.phone || user.phone,
          password: raw.password || user.password,
          // DB is snake_case, UI is camelCase - map both
          balance: Number(raw.wallet_balance ?? raw.balance ?? user.balance ?? 0),
          cumulativeIncome: Number(raw.cumulative_income ?? raw.cumulativeIncome ?? user.cumulativeIncome ?? 0),
          level: raw.level ?? user.level ?? 1,
          referralCode: raw.referral_code ?? raw.referralCode ?? user.referralCode,
          createdAt: raw.created_at ?? raw.createdAt ?? user.createdAt,
        };
        setCurrentUser(mapped);
        // Sync local so Home / other pages also see fresh 48300
        try { localStorage.setItem('currentUser', JSON.stringify(mapped)); } catch {}

        // 2. Transactions from DB for 7-day chart (accumulative per day)
        // Try both user ids (users.id != platform_users.id)
        let txs: any[] = [];
        const { data: tx1 } = await supabase
          .from('transactions')
          .select('*')
          .eq('user_id', raw.id)
          .order('created_at', { ascending: false })
          .limit(200);
        if (tx1) txs = tx1;
        // If no txs, try by phone via users table id
        if (txs.length === 0 && raw.phone) {
          const { data: u2 } = await supabase.from('users').select('id').eq('phone', raw.phone).maybeSingle();
          if (u2 && u2.id !== raw.id) {
            const { data: tx2 } = await supabase
              .from('transactions')
              .select('*')
              .eq('user_id', u2.id)
              .order('created_at', { ascending: false })
              .limit(200);
            if (tx2) txs = [...txs, ...tx2];
          }
        }

        // FIXED: was only t.type === 'income' which matches 0 rows.
        // Real types in DB: daily_income, gift, bonus, referral, checkin
        const INCOME_TYPES = ['daily_income', 'gift', 'bonus', 'referral', 'checkin', 'income', 'daily', 'task'];
        const days: { date: string; label: string; amount: number }[] = [];
        for (let i = 6; i >= 0; i--) {
          const d = new Date();
          d.setDate(d.getDate() - i);
          const dateStr = d.toDateString();
          const label = i === 0 ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'short' });
          const amount = txs
            .filter((t: any) => INCOME_TYPES.includes(String(t.type || '').toLowerCase()) && new Date(t.created_at || t.createdAt).toDateString() === dateStr)
            .reduce((s: number, t: any) => s + Number(t.amount || 0), 0);
          days.push({ date: dateStr, label, amount });
        }
        setChartData(days);

        // 3. Stats from storage helpers
        const recharges = await getRechargeOrders(user.id);
        const withdrawals = await getWithdrawOrders(user.id);
        const products = await getUserProducts(user.id);
        const commissions = await getTeamCommissions(user.id);

        const totalDeposited = recharges
          .filter((r: any) => r.status === 'completed')
          .reduce((s: number, r: any) => s + Number(r.amount || 0), 0);

        const totalWithdrawn = withdrawals
          .filter((w: any) => w.status === 'completed')
          .reduce((s: number, w: any) => s + Number(w.amount || 0), 0);

        const activeProductsCount = products.filter((p: any) => p.status === 'active').length;
        const expiredProductsCount = products.filter((p: any) => p.status === 'expired').length;
        const totalReferralEarnings =
          Number(commissions.level1 || 0) +
          Number(commissions.level2 || 0) +
          Number(commissions.level3 || 0);

        setStats({
          totalDeposited,
          totalWithdrawn,
          activeProductsCount,
          expiredProductsCount,
          totalReferralEarnings,
          totalProducts: products.length,
          pendingWithdrawals: withdrawals.filter((w: any) => w.status === 'pending').length,
        });
      } catch (error) {
        console.error('ProfilePage load error:', error);
        // Fallback to local if DB fails
        setCurrentUser(user);
      }
    };

    load();
  }, [navigate]);

  if (!currentUser) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: '#0a0a0a' }}>
        <p className="text-gray-400 text-sm">Please login to view profile...</p>
      </div>
    );
  }

  const maxIncome = Math.max(...chartData.map((d) => d.amount), 1);

  const handlePasswordUpdate = async () => {
    if (!oldPassword) {
      toast.error('Enter your current password');
      return;
    }
    if (oldPassword !== currentUser.password) {
      toast.error('Current password is incorrect');
      return;
    }
    if (!newPassword || newPassword.length < 6) {
      toast.error('New password must be at least 6 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error('New passwords do not match');
      return;
    }
    if (newPassword === oldPassword) {
      toast.error('New password must differ from current password');
      return;
    }

    setSaving(true);
    try {
      // Update DB - BOTH tables by phone (ids differ)
      await supabase.from('users').update({ password: newPassword }).eq('phone', currentUser.phone);
      await supabase.from('platform_users').update({ password: newPassword }).eq('phone', currentUser.phone);
      // Keep local in sync
      await updateUser(currentUser.id, { password: newPassword });
      setCurrentUser((prev: any) => ({ ...prev, password: newPassword }));
      toast.success('Password updated successfully');
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (error: any) {
      toast.error(error?.message || 'Password update failed');
    } finally {
      setSaving(false);
    }
  };

  const passwordStrength = (pwd: string) => {
    if (!pwd) return { label: '', color: '#333', width: '0%' };
    if (pwd.length < 6) return { label: 'Too short', color: '#ef4444', width: '25%' };
    if (pwd.length < 8) return { label: 'Weak', color: '#f59e0b', width: '50%' };
    if (/[A-Z]/.test(pwd) && /[0-9]/.test(pwd)) return { label: 'Strong', color: '#22c55e', width: '100%' };
    return { label: 'Medium', color: '#c9a84c', width: '75%' };
  };

  const strength = passwordStrength(newPassword);

  const statCards = [
    {
      icon: CreditCard,
      label: 'Total Deposited',
      value: formatUGX(stats.totalDeposited),
      sub: 'Approved recharges',
      color: '#c9a84c',
      bg: 'rgba(201,168,76,0.08)',
      border: 'rgba(201,168,76,0.25)'
    },
    {
      icon: ArrowDownToLine,
      label: 'Total Withdrawn',
      value: formatUGX(stats.totalWithdrawn),
      sub: `${stats.pendingWithdrawals} pending`,
      color: '#60a5fa',
      bg: 'rgba(96,165,250,0.08)',
      border: 'rgba(96,165,250,0.2)'
    },
    {
      icon: Package,
      label: 'Active Products',
      value: stats.activeProductsCount.toString(),
      sub: `${stats.expiredProductsCount} expired · ${stats.totalProducts} total`,
      color: '#34d399',
      bg: 'rgba(52,211,153,0.08)',
      border: 'rgba(52,211,153,0.2)'
    },
    {
      icon: Users,
      label: 'Referral Earnings',
      value: formatUGX(stats.totalReferralEarnings),
      sub: 'Across all 3 levels',
      color: '#a78bfa',
      bg: 'rgba(167,139,250,0.08)',
      border: 'rgba(167,139,250,0.2)'
    },
  ];

  return (
    <div className="app-container min-h-screen" style={{ background: '#0a0a0a' }}>
      <div className="flex items-center gap-3 p-4" style={{ background: '#111111', borderBottom: '1px solid #2a2a2a' }}>
        <button onClick={() => navigate(-1)} className="w-8 h-8 rounded-xl flex items-center justify-center" style={{ background: '#1e1e1e' }}>
          <ChevronLeft size={18} className="text-gray-400" />
        </button>
        <h1 className="text-white font-bold text-lg flex-1">My Profile</h1>
        <div className="w-8 h-8 rounded-xl flex items-center justify-center gold-gradient">
          <ShieldCheck size={15} className="text-black" />
        </div>
      </div>

      <div className="px-4 pt-4 pb-10 space-y-4">
        <div className="rounded-2xl p-5" style={{ background: 'linear-gradient(135deg, #1a1400, #2a2000)', border: '1px solid rgba(201,168,76,0.35)' }}>
          <div className="flex items-center gap-4">
            <div className="w-16 h-16 rounded-2xl flex items-center justify-center" style={{ background: 'rgba(201,168,76,0.12)', border: '2px solid rgba(201,168,76,0.4)' }}>
              <span className="text-[#c9a84c] text-2xl font-black">{String(currentUser.phone || 'U').charAt(0).toUpperCase()}</span>
            </div>

            <div>
              <p className="text-white font-black text-lg">{currentUser.phone}</p>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-[10px] font-bold text-black px-2 py-0.5 rounded-full gold-gradient">Lv{currentUser.level ?? 1}</span>
                <span className="text-gray-500 text-xs">#{currentUser.referralCode || 'N/A'}</span>
              </div>
              <p className="text-gray-600 text-xs mt-1">
                Member since {currentUser.createdAt ? new Date(currentUser.createdAt).toLocaleDateString() : 'N/A'}
              </p>
            </div>
          </div>

          <div className="mt-4 pt-4 grid grid-cols-2 gap-3" style={{ borderTop: '1px solid rgba(201,168,76,0.15)' }}>
            <div>
              <p className="text-gray-500 text-xs mb-0.5">Current Balance</p>
              <p className="text-[#c9a84c] font-black text-xl">{formatUGX(currentUser.balance || 0)}</p>
            </div>
            <div className="text-right">
              <p className="text-gray-500 text-xs mb-0.5">Cumulative Income</p>
              <p className="text-white font-black text-lg">{formatUGX(currentUser.cumulativeIncome || 0)}</p>
            </div>
          </div>
        </div>

        <div>
          <div className="flex items-center gap-2 mb-3">
            <TrendingUp size={14} className="text-[#c9a84c]" />
            <h2 className="text-white font-bold text-sm">Account Statistics</h2>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {statCards.map((stat) => {
              const Icon = stat.icon;
              return (
                <div key={stat.label} className="rounded-2xl p-4" style={{ background: stat.bg, border: `1px solid ${stat.border}` }}>
                  <div className="flex items-center gap-2 mb-2">
                    <div className="w-7 h-7 rounded-xl flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.3)' }}>
                      <Icon size={14} style={{ color: stat.color }} />
                    </div>
                    <p className="text-gray-400 text-[10px] font-medium">{stat.label}</p>
                  </div>
                  <p className="font-black text-base leading-tight" style={{ color: stat.color }}>{stat.value}</p>
                  <p className="text-gray-600 text-[10px] mt-0.5">{stat.sub}</p>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-2xl p-5" style={{ background: '#151515', border: '1px solid #2a2a2a' }}>
          <div className="flex items-center justify-between mb-1">
            <div className="flex items-center gap-2">
              <TrendingUp size={14} className="text-[#c9a84c]" />
              <h2 className="text-white font-bold text-sm">7-Day Earnings</h2>
            </div>
            <span className="text-gray-600 text-xs">
              Total: <span className="text-[#c9a84c] font-semibold">{formatUGX(chartData.reduce((s, d) => s + d.amount, 0))}</span>
            </span>
          </div>

          <p className="text-gray-600 text-[10px] mb-4">Daily income credits over the past week</p>

          {chartData.every((d) => d.amount === 0) ? (
            <div className="flex flex-col items-center justify-center py-8">
              <TrendingUp size={28} className="text-gray-700 mb-2" />
              <p className="text-gray-600 text-xs text-center">No income credits yet.</p>
              <p className="text-gray-700 text-[10px] text-center mt-1">Purchase a VIP product to start earning daily income.</p>
            </div>
          ) : (
            <>
              <ResponsiveContainer width="100%" height={160}>
                <BarChart data={chartData} barSize={28} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                  <XAxis dataKey="label" tick={{ fill: '#555', fontSize: 10 }} axisLine={false} tickLine={false} />
                  <YAxis
                    tick={{ fill: '#444', fontSize: 9 }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) => v >= 1000 ? `${(v / 1000).toFixed(0)}K` : `${v}`}
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(201,168,76,0.06)' }}
                    contentStyle={{ background: '#1e1e1e', border: '1px solid rgba(201,168,76,0.3)', borderRadius: 10, color: '#fff', fontSize: 11 }}
                    formatter={(value: number) => [formatUGX(value), 'Income']}
                    labelStyle={{ color: '#c9a84c', fontWeight: 700 }}
                  />
                  <Bar dataKey="amount" radius={[6, 6, 0, 0]}>
                    {chartData.map((entry, index) => (
                      <Cell
                        key={`cell-${index}`}
                        fill={
                          entry.amount === maxIncome && entry.amount > 0
                            ? '#c9a84c'
                            : entry.amount > 0
                              ? 'rgba(201,168,76,0.45)'
                              : '#2a2a2a'
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>

              <div className="flex items-center gap-3 mt-2 justify-center">
                <div className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-sm" style={{ background: '#c9a84c' }} />
                  <span className="text-gray-600 text-[10px]">Peak day</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-sm" style={{ background: 'rgba(201,168,76,0.45)' }} />
                  <span className="text-gray-600 text-[10px]">Income credited</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-sm" style={{ background: '#2a2a2a' }} />
                  <span className="text-gray-600 text-[10px]">No income</span>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="rounded-2xl p-5" style={{ background: '#151515', border: '1px solid #2a2a2a' }}>
          <div className="flex items-center gap-2 mb-4">
            <Lock size={14} className="text-[#c9a84c]" />
            <h2 className="text-white font-bold text-sm">Change Password</h2>
          </div>

          <div className="space-y-3">
            <div>
              <p className="text-gray-500 text-xs mb-1.5">Current Password</p>
              <div className="flex items-center rounded-xl px-3 py-3" style={{ background: '#1e1e1e', border: '1.5px solid #333' }}>
                <input
                  type={showOld ? 'text' : 'password'}
                  value={oldPassword}
                  onChange={(e) => setOldPassword(e.target.value)}
                  placeholder="Enter current password"
                  className="flex-1 bg-transparent outline-none text-sm text-white placeholder-gray-600"
                />
                <button onClick={() => setShowOld(!showOld)} className="ml-2 text-gray-500">
                  {showOld ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </div>

            <div>
              <p className="text-gray-500 text-xs mb-1.5">New Password</p>
              <div className="flex items-center rounded-xl px-3 py-3" style={{ background: '#1e1e1e', border: '1.5px solid #333' }}>
                <input
                  type={showNew ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="flex-1 bg-transparent outline-none text-sm text-white placeholder-gray-600"
                />
                <button onClick={() => setShowNew(!showNew)} className="ml-2 text-gray-500">
                  {showNew ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>

              {newPassword.length > 0 && (
                <div className="mt-1.5">
                  <div className="h-1 rounded-full overflow-hidden" style={{ background: '#2a2a2a' }}>
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{ width: strength.width, background: strength.color }}
                    />
                  </div>
                  <p className="text-[10px] mt-0.5 font-medium" style={{ color: strength.color }}>{strength.label}</p>
                </div>
              )}
            </div>

            <div>
              <p className="text-gray-500 text-xs mb-1.5">Confirm New Password</p>
              <div
                className="flex items-center rounded-xl px-3 py-3"
                style={{
                  background: '#1e1e1e',
                  border: `1.5px solid ${
                    confirmPassword && newPassword && confirmPassword === newPassword
                      ? 'rgba(34,197,94,0.4)'
                      : '#333'
                  }`
                }}
              >
                <input
                  type={showConfirm ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  className="flex-1 bg-transparent outline-none text-sm text-white placeholder-gray-600"
                />

                <div className="flex items-center gap-1 ml-2">
                  {confirmPassword && newPassword && (
                    confirmPassword === newPassword
                      ? <CheckCircle size={13} className="text-green-400" />
                      : <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: '#ef4444' }} />
                  )}

                  <button onClick={() => setShowConfirm(!showConfirm)} className="text-gray-500">
                    {showConfirm ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </div>
            </div>

            <button
              onClick={handlePasswordUpdate}
              disabled={saving}
              className="w-full py-3.5 rounded-xl font-bold text-black text-sm gold-gradient disabled:opacity-60 flex items-center justify-center gap-2 mt-1"
            >
              <Lock size={14} />
              {saving ? 'Updating...' : 'Update Password'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
    }
