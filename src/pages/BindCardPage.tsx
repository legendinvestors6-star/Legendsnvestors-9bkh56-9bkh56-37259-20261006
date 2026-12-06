import { useState, useEffect } from 'react';
import { ChevronLeft, ChevronDown } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { getCurrentUser, updateUser } from '@/lib/storage';

const BANKS = ['MTN', 'AIRTEL'];

export default function BindCardPage() {
  const navigate = useNavigate();
  const localUser = getCurrentUser();
  const [bank, setBank] = useState(localUser?.bankCard?.bank || (localUser as any)?.bank_card?.bank || '');
  const [holderName, setHolderName] = useState(localUser?.bankCard?.holderName || (localUser as any)?.bank_card?.holderName || localUser?.phone || '');
  const [accountNumber, setAccountNumber] = useState(localUser?.bankCard?.accountNumber || (localUser as any)?.bank_card?.accountNumber || '');
  const [showBankPicker, setShowBankPicker] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dbUser, setDbUser] = useState<any>(null);

  // FIX: Load existing card from DB, not just localStorage
  useEffect(() => {
    const load = async () => {
      const phone = localUser?.phone || (localUser as any)?.phone_number || '';
      if (!phone && !localUser?.id) return;
      try {
        let data: any = null;
        if (phone) {
          const { data: u1 } = await supabase.from('users').select('*').eq('phone', phone).maybeSingle();
          if (u1) data = u1;
          else {
            const { data: u2 } = await supabase.from('platform_users').select('*').eq('phone', phone).maybeSingle();
            if (u2) data = u2;
          }
        }
        if (!data && localUser?.id) {
          const { data: u3 } = await supabase.from('users').select('*').eq('id', localUser.id).maybeSingle();
          if (u3) data = u3;
        }
        if (data) {
          setDbUser(data);
          const card = data.bankCard || data.bank_card || null;
          // bank_card may be stored as JSON string or object
          const parsed = typeof card === 'string' ? (() => { try { return JSON.parse(card); } catch { return null; } })() : card;
          if (parsed) {
            if (parsed.bank) setBank(parsed.bank);
            if (parsed.holderName) setHolderName(parsed.holderName);
            if (parsed.accountNumber) setAccountNumber(parsed.accountNumber);
          }
        }
      } catch {}
    };
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const currentUser = dbUser || localUser;

  if (!localUser) { navigate('/'); return null; }

  const handleConfirm = async () => {
    if (!bank) { toast.error('Please select a bank'); return; }
    if (!holderName.trim()) { toast.error('Please enter account holder name'); return; }
    if (!accountNumber.trim()) { toast.error('Please enter bank account number'); return; }
    setSaving(true);

    const bankCard = { bank, holderName: holderName.trim(), accountNumber: accountNumber.trim() };
    const phone = currentUser?.phone || (currentUser as any)?.phone_number || '';

    try {
      // 1. Save to DB - BOTH tables, by phone (ids differ)
      // Try object first (if column is jsonb), fallback to string
      let dbError: any = null;
      if (phone) {
        const r1 = await supabase.from('users').update({ bank_card: bankCard } as any).eq('phone', phone);
        if (r1.error) {
          // Column might be text - try JSON string
          const r1b = await supabase.from('users').update({ bank_card: JSON.stringify(bankCard) } as any).eq('phone', phone);
          dbError = r1b.error;
        }
        const r2 = await supabase.from('platform_users').update({ bank_card: bankCard } as any).eq('phone', phone);
        if (r2.error) {
          await supabase.from('platform_users').update({ bank_card: JSON.stringify(bankCard) } as any).eq('phone', phone);
        }
        // Also try bankCard camelCase column if it exists
        await supabase.from('users').update({ bankCard: bankCard } as any).eq('phone', phone).then(() => {});
      } else if (currentUser?.id) {
        await supabase.from('users').update({ bank_card: bankCard } as any).eq('id', currentUser.id);
      }
      if (dbError) console.log('bank_card DB save warning:', dbError.message);

      // 2. Save to localStorage too - so old pages still see it
      updateUser(currentUser.id, {
        bankCard,
      } as any);
      // Also update legend_user directly
      try {
        const raw = localStorage.getItem('legend_user');
        if (raw) {
          const u = JSON.parse(raw);
          u.bankCard = bankCard;
          u.bank_card = bankCard;
          localStorage.setItem('legend_user', JSON.stringify(u));
        }
      } catch {}

      toast.success('Bank card bound successfully!');
      navigate('/mine');
    } catch (e: any) {
      console.error(e);
      toast.error(e?.message || 'Failed to bind card');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="app-container min-h-screen" style={{ background: '#0a0a0a' }}>
      {showBankPicker && (
        <div className="fixed inset-0 z-50 flex items-end justify-center" style={{ background: 'rgba(0,0,0,0.8)' }}>
          <div className="w-full max-w-[480px] rounded-t-3xl" style={{ background: '#1a1a1a', border: '1px solid #2a2a2a' }}>
            <div className="flex items-center justify-between px-5 py-4" style={{ borderBottom: '1px solid #2a2a2a' }}>
              <button onClick={() => setShowBankPicker(false)} className="text-gray-400 text-sm">Cancel</button>
              <p className="text-white font-bold">Select Bank</p>
              <button onClick={() => setShowBankPicker(false)} className="text-[#c9a84c] font-bold text-sm">Confirm</button>
            </div>
            {BANKS.map(b => (
              <button key={b} onClick={() => { setBank(b); setShowBankPicker(false); }}
                className="w-full px-5 py-4 text-left transition-colors hover:bg-white/5" style={{ borderBottom: '1px solid #222' }}>
                <span className="text-white text-base font-medium">{b}</span>
                {bank === b && <span className="float-right text-[#c9a84c]">✓</span>}
              </button>
            ))}
            <div className="h-6" />
          </div>
        </div>
      )}

      <div className="flex items-center gap-3 p-4" style={{ background: '#111111', borderBottom: '1px solid #2a2a2a' }}>
        <button onClick={() => navigate(-1)} className="w-8 h-8 rounded-xl flex items-center justify-center" style={{ background: '#1e1e1e' }}>
          <ChevronLeft size={18} className="text-gray-400" />
        </button>
        <div className="flex items-center gap-2">
          <div className="flex flex-col gap-0.5">
            <div className="w-4 h-0.5 gold-gradient rounded-full" />
            <div className="w-4 h-0.5 gold-gradient rounded-full" />
            <div className="w-4 h-0.5 gold-gradient rounded-full" />
          </div>
          <h1 className="text-white font-bold text-lg">Bind Bank Card</h1>
        </div>
      </div>

      <div className="px-4 mt-4 space-y-4">
        <div className="rounded-2xl p-5" style={{ background: '#151515', border: '1px solid #2a2a2a' }}>
          {[
            { label: '* Select Bank', value: bank || 'Please select', isSelector: true },
            { label: '* Account Holder Name', value: holderName, setter: setHolderName, placeholder: 'User name' },
            { label: '* Bank Account', value: accountNumber, setter: setAccountNumber, placeholder: 'Enter MTN or Airtel number' },
          ].map((field, i) => (
            <div key={i} className="mb-4">
              <label className="text-[#c9a84c] text-sm font-semibold mb-2 block">{field.label}</label>
              {field.isSelector ? (
                <button onClick={() => setShowBankPicker(true)}
                  className="w-full flex items-center justify-between px-4 py-4 rounded-xl text-left"
                  style={{ background: '#1e1e1e', border: '1.5px solid #333' }}>
                  <span className={bank ? 'text-white' : 'text-gray-600'}>{field.value}</span>
                  <ChevronDown size={16} className="text-gray-500" />
                </button>
              ) : (
                <input type="text" value={field.value}
                  onChange={e => field.setter && field.setter(e.target.value)}
                  placeholder={field.placeholder}
                  className="w-full px-4 py-4 rounded-xl outline-none text-sm text-white placeholder-gray-600"
                  style={{ background: '#1e1e1e', border: '1.5px solid #333' }} />
              )}
            </div>
          ))}

          <button onClick={() => void handleConfirm()} disabled={saving} className="w-full gold-gradient py-4 rounded-xl font-bold text-black text-base disabled:opacity-60">
            {saving ? 'Saving...' : 'Confirm'}
          </button>
        </div>

        <div className="rounded-2xl p-4" style={{ background: '#151515', border: '1px solid #2a2a2a' }}>
          <p className="text-gray-500 text-xs">Please enter your actual MTN or Airtel Money account number. Incorrect information may result in failed withdrawals.</p>
        </div>
      </div>
    </div>
  );
      }
