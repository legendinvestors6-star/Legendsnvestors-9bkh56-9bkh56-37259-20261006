import { useState, useEffect } from 'react';
import { ChevronLeft, Check, Gift } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { getCurrentUser, formatUGX } from '@/lib/storage';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';

const TASKS = [
  { level: 'Lv1', label: 'Invite 5 Level 1 investors', reward: 10000, target: 5 },
  { level: 'Lv2', label: 'Invite 10 Level 1 investors', reward: 40000, target: 10 },
  { level: 'Lv3', label: 'Invite 30 Level 1 investors', reward: 130000, target: 30 },
  { level: 'Lv4', label: 'Invite 60 Level 1 investors', reward: 280000, target: 60 },
];

function normalizeUG(p: string): string {
  let s = String(p || '').replace(/\D/g, '');
  if (s.startsWith('256')) s = s.slice(3);
  if (s.startsWith('254')) s = s.slice(3);
  if (s.startsWith('0')) s = s.slice(1);
  return s;
}

export default function TaskCenterPage() {
  const navigate = useNavigate();
  const currentUser = getCurrentUser();
  const [l1Investors, setL1Investors] = useState(0);
  const [l1Total, setL1Total] = useState(0);
  const [claimed, setClaimed] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [claiming, setClaiming] = useState<string | null>(null);
  const [debug, setDebug] = useState<any>(null);

  useEffect(() => {
    if (!currentUser) { navigate('/'); return; }
    try {
      const saved = JSON.parse(localStorage.getItem(`legend_tasks_claimed_${currentUser.phone}`) || '[]');
      setClaimed(saved);
    } catch {}
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = async () => {
    const phone = currentUser?.phone || '';
    if (!phone) { setLoading(false); return; }

    // 1. Get team via get_team_stats
    const { data: team } = await supabase.rpc('get_team_stats', { p_phone: phone });
    const members = team || [];
    const l1 = members.filter((m: any) => Number(m.level) === 1);
    setL1Total(l1.length);

    if (l1.length === 0) {
      setL1Investors(0);
      setDebug({ team: members.length, l1: 0, products: 0, investors: 0, phone });
      setLoading(false);
      return;
    }

    // 2. RULE: Investor = L1 who REGISTERED via your link + BOUGHT a product
    // Register only / deposit only = NOT counted
    const l1Ids = l1.map((m: any) => String(m.member_id || m.id)).filter(Boolean);
    const l1Phones = l1.map((m: any) => m.member_phone).filter(Boolean);

    const [byId, byPhone] = await Promise.all([
      supabase.from('user_products').select('id,user_id,phone_number').in('user_id', l1Ids).limit(500),
      l1Phones.length ? supabase.from('user_products').select('id,user_id,phone_number').in('phone_number', l1Phones).limit(500) : { data: [] as any[] },
    ]);

    const buyersById = new Set((byId.data || []).map((p: any) => String(p.user_id)));
    const buyersByPhone = new Set((byPhone.data || []).map((p: any) => normalizeUG(p.phone_number || '')));
    // Also add phone buyers from byId
    (byId.data || []).forEach((p: any) => { if (p.phone_number) buyersByPhone.add(normalizeUG(p.phone_number)); });
    (byPhone.data || []).forEach((p: any) => { if (p.user_id) buyersById.add(String(p.user_id)); });

    let count = 0;
    l1.forEach((m: any) => {
      const byIdMatch = buyersById.has(String(m.member_id || m.id));
      const byPhoneMatch = m.member_phone && buyersByPhone.has(normalizeUG(m.member_phone));
      if (byIdMatch || byPhoneMatch) count++;
    });

    setL1Investors(count);
    setDebug({ team: members.length, l1: l1.length, products: (byId.data || []).length + (byPhone.data || []).length, investors: count, phone });
    setLoading(false);
  };

  if (!currentUser) { navigate('/'); return null; }

  const cumulativeRewards = TASKS.filter(t => claimed.includes(t.level)).reduce((s, t) => s + t.reward, 0);

  const claim = async (task: typeof TASKS[0]) => {
    if (claimed.includes(task.level)) return;
    if (l1Investors < task.target) {
      toast.error(`Need ${task.target} L1 investors who bought a product. You have ${l1Investors}`);
      return;
    }
    setClaiming(task.level);
    try {
      // 1. Record in transactions -> shows in Records -> Bonus
      const { error: txError } = await supabase.from('transactions').insert({
        user_id: currentUser.id,
        type: 'bonus',
        amount: task.reward,
        description: `Task Reward - ${task.level}: ${task.label}`,
        status: 'completed',
      });
      if (txError) console.warn('transactions insert failed', txError);

      // 2. Add to REAL balance in users table
      const { data: u } = await supabase.from('users').select('id,balance').eq('phone', currentUser.phone).maybeSingle();
      if (u?.id) {
        await supabase.from('users').update({ balance: Number(u.balance || 0) + task.reward }).eq('id', u.id);
      }

      // 3. Add to REAL balance in platform_users table
      const { data: pu } = await supabase.from('platform_users').select('id,balance').eq('phone', currentUser.phone).maybeSingle();
      if (pu?.id) {
        await supabase.from('platform_users').update({ balance: Number(pu.balance || 0) + task.reward }).eq('id', pu.id);
      }

      // 4. Save claimed - prevents double claim
      const next = [...claimed, task.level];
      setClaimed(next);
      localStorage.setItem(`legend_tasks_claimed_${currentUser.phone}`, JSON.stringify(next));

      // 5. Update local balance immediately
      try {
        const raw = localStorage.getItem('legend_user');
        if (raw) {
          const lu = JSON.parse(raw);
          lu.balance = Number(lu.balance || 0) + task.reward;
          localStorage.setItem('legend_user', JSON.stringify(lu));
        }
      } catch {}

      toast.success(`Claimed ${formatUGX(task.reward)}! Added to your balance.`);
    } catch (e) {
      console.error(e);
      toast.error('Claim failed, try again');
    } finally {
      setClaiming(null);
    }
  };

  if (loading) return <div className="min-h-screen bg-black text-white flex items-center justify-center">Loading tasks...</div>;

  return (
    <div className="app-container min-h-screen" style={{ background: '#0a0a0a' }}>
      <div className="flex items-center gap-3 p-4" style={{ background: '#111111', borderBottom: '1px solid #2a2a2a' }}>
        <button onClick={() => navigate(-1)} className="w-8 h-8 rounded-xl flex items-center justify-center" style={{ background: '#1e1e1e' }}>
          <ChevronLeft size={18} className="text-gray-400" />
        </button>
        <h1 className="text-white font-bold text-lg">Task Center</h1>
      </div>

      {/* Cumulative Rewards */}
      <div className="mx-4 mt-4 rounded-2xl p-5" style={{ background: 'linear-gradient(135deg, #1a1400, #2a2000)', border: '1px solid rgba(201,168,76,0.3)' }}>
        <p className="text-gray-400 text-sm mb-1">Cumulative rewards</p>
        <p className="text-[#c9a84c] text-3xl font-black">{formatUGX(cumulativeRewards)}</p>
        <p className="text-gray-500 text-xs mt-2">L1 Investors (bought product): <span className="text-white font-bold">{l1Investors}</span> / L1 Registered: {l1Total}</p>
        {debug && <p className="text-gray-600 text-[10px] mt-1">Team:{debug.team} | L1:{debug.l1} | L1 Investors:{debug.investors}</p>}
      </div>

      {/* Task List */}
      <div className="px-4 mt-4 space-y-3">
        {TASKS.map(task => {
          const progress = Math.min(l1Investors, task.target);
          const pct = Math.min(100, (l1Investors / task.target) * 100);
          const isClaimed = claimed.includes(task.level);
          const canClaim = l1Investors >= task.target && !isClaimed;
          return (
            <div key={task.level} className="rounded-2xl p-4" style={{ background: '#151515', border: canClaim ? '1px solid rgba(201,168,76,0.5)' : '1px solid #2a2a2a' }}>
              <div className="flex items-start justify-between mb-3">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-xs font-black text-black px-2 py-0.5 rounded-full gold-gradient">{task.level}</span>
                    <span className="text-gray-300 text-sm">{task.label}</span>
                  </div>
                  <p className="text-gray-500 text-xs">Get: <span className="text-[#c9a84c] font-bold">{formatUGX(task.reward)}</span></p>
                </div>
                {isClaimed ? (
                  <span className="text-[10px] text-green-400 px-2 py-1 rounded-full flex items-center gap-1" style={{ background: 'rgba(34,197,94,0.1)' }}><Check size={10} /> Claimed</span>
                ) : canClaim ? (
                  <button onClick={() => claim(task)} disabled={claiming === task.level} className="text-[11px] font-bold text-black px-3 py-1.5 rounded-full gold-gradient flex items-center gap-1">
                    <Gift size={11} /> {claiming === task.level ? 'Claiming...' : 'Claim'}
                  </button>
                ) : (
                  <span className="text-[10px] text-gray-600 px-2 py-1 rounded-full" style={{ background: '#222' }}>In Progress</span>
                )}
              </div>

              <div className="flex items-center justify-between text-xs text-gray-500 mb-2">
                <span>{progress} Current</span>
                <span>{task.target} Target</span>
              </div>

              <div className="w-full h-1.5 rounded-full" style={{ background: '#2a2a2a' }}>
                <div className="h-1.5 rounded-full gold-gradient" style={{ width: `${pct}%` }} />
              </div>
              <p className="text-[10px] text-gray-600 mt-1">{progress}/{task.target} Progress - {Math.floor(pct)}%</p>
            </div>
          );
        })}
      </div>
      <div className="h-6" />
    </div>
  );
                          }
