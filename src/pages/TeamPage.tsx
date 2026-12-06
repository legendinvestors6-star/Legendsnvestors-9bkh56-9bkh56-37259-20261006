import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Copy, Check, Users, Share2 } from 'lucide-react';
import AppLayout from '@/components/layout/AppLayout';
import { formatUGX } from '@/lib/storage';
import { toast } from 'sonner';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY);

function getSupaUser() {
  try {
    const raw = localStorage.getItem('legend_user');
    if (!raw) return null;
    const u = JSON.parse(raw);
    return {
      id: u.id,
      phone: u.phone,
      balance: u.balance || 0,
      referralCode: u.referral_code,
      referral_code: u.referral_code,
      level: u.level || 1,
    };
  } catch { return null; }
}

export default function TeamPage() {
  const navigate = useNavigate();
  const [currentUser] = useState(() => getSupaUser());
  const [copied, setCopied] = useState(false);
  const [team, setTeam] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [teamDeposit, setTeamDeposit] = useState(0);
  const [teamProductSales, setTeamProductSales] = useState(0);
  const [commissions, setCommissions] = useState({ level1: 0, level2: 0, level3: 0 });
  const [memberCommission, setMemberCommission] = useState<Record<string, number>>({});
  const [referralCode, setReferralCode] = useState(currentUser?.referralCode || '');

  // FIX 1: Always fetch FRESH referral_code from Supabase, don't trust stale localStorage
  useEffect(() => {
    const fetchFreshCode = async () => {
      if (!currentUser?.id) return;
      const { data } = await supabase
        .from('platform_users')
        .select('referral_code')
        .eq('id', currentUser.id)
        .single();
      if (data?.referral_code) {
        setReferralCode(data.referral_code);
        // Update localStorage so next time it's not stale
        const raw = localStorage.getItem('legend_user');
        if (raw) {
          try {
            const u = JSON.parse(raw);
            u.referral_code = data.referral_code;
            localStorage.setItem('legend_user', JSON.stringify(u));
          } catch {}
        }
      }
    };
    fetchFreshCode();
  }, [currentUser?.id]);

  useEffect(() => {
    if (!currentUser) { navigate('/login'); return; }
    const load = async () => {
      const { data, error } = await supabase.rpc('get_team_stats', { p_phone: currentUser.phone });
      if (error) console.error(error);
      const members = data || [];
      setTeam(members);

      if (members.length > 0) {
        const memberIds = members.map((m: any) => String(m.member_id || m.id)).filter(Boolean);
        const memberPhones = members.map((m: any) => m.member_phone).filter(Boolean);

        // --- 1. Team Deposit (for display only, NOT for commission) ---
        const [depById, depByPhone] = await Promise.all([
          supabase.from('investment_packages').select('id,user_id, amount, status, phone_number').in('user_id', memberIds).limit(500),
          memberPhones.length ? supabase.from('investment_packages').select('id,user_id, amount, status, phone_number').in('phone_number', memberPhones).limit(500) : { data: [] as any[] },
        ]);
        const allDeps = [...(depById.data || []), ...(depByPhone.data || [])];
        const seenDep = new Set();
        const uniqueDeps = allDeps.filter((d: any) => {
          const key = d.id ? String(d.id) : `${d.user_id}-${d.amount}-${d.status}`;
          if (seenDep.has(key)) return false; seenDep.add(key); return true;
        });
        const completedDeps = uniqueDeps.filter((d: any) => ['completed','approved','paid','successful','submitted'].includes(String(d.status||'').toLowerCase()));
        setTeamDeposit(completedDeps.reduce((s, d: any) => s + Number(d.amount || 0), 0));

        // --- 2. Commission ONLY from PRODUCT PURCHASES ---
        const [prodById, prodByPhone] = await Promise.all([
          supabase.from('user_products').select('id,user_id, price, purchase_date').in('user_id', memberIds).limit(500),
          memberPhones.length ? supabase.from('user_products').select('id,user_id, price, purchase_date').in('user_id', memberPhones).limit(500) : { data: [] as any[] },
        ]);
        const allProds = [...(prodById.data || []), ...(prodByPhone.data || [])];
        const seenProd = new Set();
        const uniqueProds = allProds.filter((p: any) => {
          const key = p.id ? String(p.id) : `${p.user_id}-${p.price}-${p.purchase_date}`;
          if (seenProd.has(key)) return false; seenProd.add(key); return true;
        });

        const levelById = new Map<string, number>();
        const levelByPhone = new Map<string, number>();
        members.forEach((m: any) => {
          if (m.member_id) levelById.set(String(m.member_id), Number(m.level));
          if (m.member_phone) levelByPhone.set(String(m.member_phone), Number(m.level));
        });

        const RATES: Record<number, number> = { 1: 0.27, 2: 0.02, 3: 0.01 };
        let buyL1 = 0, buyL2 = 0, buyL3 = 0;
        const perMember: Record<string, number> = {};
        uniqueProds.forEach((p: any) => {
          const amt = Number(p.price || 0);
          let lvl = levelById.get(String(p.user_id));
          if (!lvl) return;
          const comm = Math.floor(amt * (RATES[lvl] || 0));
          if (lvl === 1) buyL1 += amt;
          else if (lvl === 2) buyL2 += amt;
          else if (lvl === 3) buyL3 += amt;
          const key = String(p.user_id);
          perMember[key] = (perMember[key] || 0) + comm;
        });

        setTeamProductSales(buyL1 + buyL2 + buyL3);
        setMemberCommission(perMember);
        setCommissions({
          level1: Math.floor(buyL1 * 0.27),
          level2: Math.floor(buyL2 * 0.02),
          level3: Math.floor(buyL3 * 0.01),
        });
      }
      setLoading(false);
    };
    load();
  }, []);

  if (!currentUser) return <div className="min-h-screen bg-black text-white flex items-center justify-center">Loading...</div>;

  const level1 = team.filter((m: any) => Number(m.level) === 1);
  const level2 = team.filter((m: any) => Number(m.level) === 2);
  const level3 = team.filter((m: any) => Number(m.level) === 3);
  const totalTeam = team.length;
  const totalCommission = commissions.level1 + commissions.level2 + commissions.level3;

  // FIX 2: Use fresh referralCode state, not stale localStorage value
  const referralUrl = `${window.location.origin}/register?ref=${referralCode || ''}`;

  const copy = () => {
    if (!referralCode) {
      toast.error('Referral code not loaded yet, wait a second and try again');
      return;
    }
    navigator.clipboard.writeText(referralUrl);
    setCopied(true);
    toast.success('Invite link copied!');
    setTimeout(() => setCopied(false), 2000);
  };

  const levels = [
    { level: 1, members: level1.length, rate: '27%', commission: commissions.level1 },
    { level: 2, members: level2.length, rate: '2%', commission: commissions.level2 },
    { level: 3, members: level3.length, rate: '1%', commission: commissions.level3 },
  ];

  if (loading) return <div className="min-h-screen bg-black text-white flex items-center justify-center">Loading team...</div>;

  const getMemberComm = (member: any) => {
    return memberCommission[String(member.member_id)] || memberCommission[String(member.member_phone)] || 0;
  };

  const renderMembers = (title: string, members: any[], label: string) => (
    members.length > 0 ? (
      <div className="px-4 space-y-2 mb-4">
        <h3 className="text-white font-semibold text-sm">{title} ({members.length})</h3>
        {members.map((member: any) => {
          const comm = getMemberComm(member);
          const bought = comm > 0;
          return (
            <div key={member.member_id || member.member_phone} className="rounded-xl p-3 flex items-center justify-between" style={{ background: '#151515', border: '1px solid #2a2a2a' }}>
              <div>
                <p className="text-white text-sm font-medium">{member.member_name || member.member_phone}</p>
                <p className="text-gray-500 text-xs">{member.joined_at ? new Date(member.joined_at).toLocaleDateString() : ''} - {member.member_phone}</p>
                <p className="text-[11px] mt-0.5" style={{ color: bought ? '#22c55e' : '#f59e0b' }}>{bought ? `✅ Bought product - You earn ${formatUGX(comm)}` : '⏳ Registered - No product yet, no commission'}</p>
              </div>
              <span className="text-[#c9a84c] text-xs font-semibold">{label}</span>
            </div>
          );
        })}
      </div>
    ) : null
  );

  return (
    <AppLayout>
      <div className="px-4 pt-4 pb-2">
        <h1 className="text-white text-xl font-black flex items-center gap-2">
          <span className="w-1 h-6 gold-gradient rounded-full inline-block" />
          Team
        </h1>
      </div>

      <div className="mx-4 mb-3 rounded-2xl p-5" style={{ background: 'linear-gradient(135deg, #1a1400, #2a2000)', border: '1px solid rgba(201,168,76,0.3)' }}>
        <div className="flex items-center gap-2 mb-4">
          <Users size={18} className="text-[#c9a84c]" />
          <span className="text-[#c9a84c] font-semibold text-sm">Total Team</span>
          <span className="text-white font-black text-2xl ml-auto">{totalTeam}</span>
        </div>
        <div className="flex justify-between items-center pt-3" style={{ borderTop: '1px solid rgba(201,168,76,0.2)' }}>
          <div>
            <p className="text-3xl font-black text-[#c9a84c]">{formatUGX(teamDeposit)}</p>
            <p className="text-gray-500 text-xs mt-0.5">Team Deposit</p>
          </div>
          <div className="text-right">
            <p className="text-xl font-black text-[#c9a84c]">{formatUGX(totalCommission)}</p>
            <p className="text-gray-500 text-xs mt-0.5">Total Commission</p>
          </div>
        </div>
        <p className="text-gray-500 text-[11px] mt-2">Team Product Sales: {formatUGX(teamProductSales)} - Commission is calculated from this, not deposits</p>
      </div>

      <div className="mx-4 mb-3 rounded-2xl p-4" style={{ background: '#151515', border: '1px solid #2a2a2a' }}>
        <p className="text-gray-400 text-sm mb-2 font-medium">Share URL</p>
        <div className="flex items-center gap-2 mb-3">
          <div className="flex-1 rounded-xl px-3 py-2.5 text-xs text-gray-400 truncate" style={{ background: '#1e1e1e', border: '1px solid #333' }}>
            {referralCode ? referralUrl : 'Loading your invite link...'}
          </div>
          <button onClick={copy} className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: '#2a2a2a' }}>
            {copied ? <Check size={14} className="text-green-400" /> : <Copy size={14} className="text-gray-400" />}
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button onClick={copy} className="py-3.5 rounded-xl font-bold text-black text-sm gold-gradient flex items-center justify-center gap-2">
            {copied ? <Check size={16} /> : <Copy size={16} />}
            {copied ? 'Copied!' : 'Copy Link'}
          </button>
          <button onClick={() => navigate('/invite')}
            className="py-3.5 rounded-xl font-bold text-sm flex items-center justify-center gap-2"
            style={{ background: 'rgba(201,168,76,0.15)', border: '1px solid rgba(201,168,76,0.3)', color: '#c9a84c' }}>
            <Share2 size={16} /> Invite Page
          </button>
        </div>
        <p className="text-gray-600 text-[11px] mt-3 text-center">Friend must register with your link + buy a product for you to earn. Gift code bonus needs no product.</p>
      </div>

      <div className="px-4 space-y-2 mb-4">
        {levels.map((lvl, i) => (
          <div key={lvl.level} className="rounded-2xl p-4" style={{
            background: i === 0 ? 'linear-gradient(135deg, #1a1400, #2a2000)' : '#151515',
            border: i === 0 ? '1px solid rgba(201,168,76,0.4)' : '1px solid #2a2a2a',
          }}>
            <div className="flex items-center justify-between">
              <div>
                <p className="font-black text-white text-base">Level {lvl.level}</p>
                <p className="text-gray-500 text-xs mt-0.5">{lvl.members} Members</p>
              </div>
              <div className="text-right">
                <div className="flex items-center gap-4">
                  <div className="text-right">
                    <p className="text-[10px] text-gray-500">Rate</p>
                    <p className="text-[#c9a84c] font-black text-2xl">{lvl.rate}</p>
                  </div>
                  <div style={{ width: 1, height: 40, background: 'rgba(201,168,76,0.2)' }} />
                  <div className="text-right">
                    <p className="text-[10px] text-gray-500">Commission</p>
                    <p className="text-white font-bold text-sm">{formatUGX(lvl.commission)}</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      {totalTeam === 0 ? (
        <div className="mx-4 rounded-2xl p-10 text-center" style={{ background: '#151515' }}>
          <Users size={32} className="text-gray-600 mx-auto mb-2" />
          <p className="text-gray-600 text-sm">No Members yet</p>
          <p className="text-gray-700 text-xs mt-1">Share your invite link to grow your team</p>
        </div>
      ) : (
        <>
          {renderMembers('Level 1 Members', level1, 'L1')}
          {renderMembers('Level 2 Members', level2, 'L2')}
          {renderMembers('Level 3 Members', level3, 'L3')}
        </>
      )}
      <div className="h-4" />
    </AppLayout>
  );
    }
