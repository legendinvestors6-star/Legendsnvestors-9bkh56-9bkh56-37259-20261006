import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShoppingBag, Clock, CheckCircle, XCircle, Timer } from 'lucide-react';
import AppLayout from '@/components/layout/AppLayout';
import {
  getCurrentUser,
  getUserProductsAsync,
  purchaseProduct,
  formatUGX,
  getFreshBalanceFromSupabase,
} from '@/lib/storage';
import { PRODUCTS } from '@/constants/products';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import type { UserProduct } from '@/types';

const BMW_IMAGES = [
  'https://unsplash.com',
  'https://unsplash.com',
  'https://unsplash.com',
  'https://unsplash.com',
];

function getRemainingMs(endDate: string): number {
  return Math.max(0, new Date(endDate).getTime() - Date.now());
}

function getRemainingPercent(purchaseDate: string, endDate: string): number {
  const total = new Date(endDate).getTime() - new Date(purchaseDate).getTime();
  if (!Number.isFinite(total) || total <= 0) return 0;
  const elapsed = Date.now() - new Date(purchaseDate).getTime();
  return Math.max(0, Math.min(100, ((total - elapsed) / total) * 100));
}

async function creditReferralCommissions(buyerId: string, buyerPhone: string, productPrice: number) {
  try {
    const RATES: Record<number, number> = { 1: 0.27, 2: 0.02, 3: 0.01 };
    const cleanDigits = (p: string) => {
      const d = String(p || '').replace(/\D/g, '');
      return d.startsWith('256') ? d.slice(3) : d.startsWith('0') ? d.slice(1) : d;
    };
    const phoneVariants = (p: string) => {
      const c = cleanDigits(p);
      return c ? Array.from(new Set([p, c, `0${c}`, `256${c}`, `+256${c}`])) : [p].filter(Boolean);
    };

    let buyerRow: any = null;
    if (buyerId) {
      const { data } = await supabase.from('platform_users').select('*').eq('id', buyerId).maybeSingle();
      buyerRow = data;
    }
    if (!buyerRow && buyerPhone) {
      const { data } = await supabase
        .from('platform_users')
        .select('*')
        .in('phone', phoneVariants(buyerPhone))
        .limit(1)
        .maybeSingle();
      buyerRow = data;
    }
    if (!buyerRow) return;

    let currentRefCode =
      buyerRow.referred_by ||
      buyerRow.referrer_code ||
      buyerRow.invite_code ||
      buyerRow.invited_by ||
      buyerRow.parent_code ||
      '';
    let currentRefId = buyerRow.referrer_id || buyerRow.parent_id || '';

    for (let level = 1; level <= 3; level++) {
      if (!currentRefCode && !currentRefId) break;

      let upline: any = null;
      if (currentRefId) {
        const { data } = await supabase
          .from('platform_users')
          .select('*')
          .eq('id', currentRefId)
          .maybeSingle();
        upline = data;
      }
      if (!upline && currentRefCode) {
        const refStr = String(currentRefCode).trim();
        const { data: byCode } = await supabase
          .from('platform_users')
          .select('*')
          .eq('referral_code', refStr)
          .maybeSingle();
        upline = byCode;

        if (!upline) {
          const { data: byPhone } = await supabase
            .from('platform_users')
            .select('*')
            .in('phone', phoneVariants(refStr))
            .limit(1)
            .maybeSingle();
          upline = byPhone;
        }
      }

      if (!upline || String(upline.id) === String(buyerRow.id)) break;

      const commAmount = Math.floor(productPrice * (RATES[level] || 0));
      if (commAmount > 0) {
        const thirtySecsAgo = new Date(Date.now() - 30_000).toISOString();
        const { data: recentTx } = await supabase
          .from('transactions')
          .select('id')
          .eq('user_id', upline.id)
          .in('type', ['referral', 'commission'])
          .eq('amount', commAmount)
          .gte('created_at', thirtySecsAgo)
          .limit(1);

        if (!recentTx || recentTx.length === 0) {
          const newBalance = Number(upline.balance || 0) + commAmount;
          const newCumulative = Number(upline.cumulative_income || 0) + commAmount;
          const newTotalComm = Number(upline.total_commission || 0) + commAmount;

          await supabase
            .from('platform_users')
            .update({
              balance: newBalance,
              cumulative_income: newCumulative,
              total_commission: newTotalComm,
            })
            .eq('id', upline.id);

          if (upline.phone) {
            const { data: uRow } = await supabase
              .from('users')
              .select('id,balance,cumulative_income')
              .in('phone', phoneVariants(upline.phone))
              .limit(1)
              .maybeSingle();
            if (uRow) {
              await supabase
                .from('users')
                .update({
                  balance: Number(uRow.balance || 0) + commAmount,
                  cumulative_income: Number(uRow.cumulative_income || 0) + commAmount,
                })
                .eq('id', uRow.id);
            }
          }

          await supabase.from('transactions').insert({
            user_id: upline.id,
            type: 'referral',
            amount: commAmount,
            description: `Level ${level} referral commission from ${buyerRow.phone || buyerPhone}`,
            status: 'completed',
          });

          try {
            await supabase.from('commissions').insert({
              user_id: upline.id,
              from_user_id: buyerRow.id,
              level,
              amount: commAmount,
            });
          } catch {}
        }
      }

      currentRefCode =
        upline.referred_by ||
        upline.referrer_code ||
        upline.invite_code ||
        upline.invited_by ||
        upline.parent_code ||
        '';
      currentRefId = upline.referrer_id || upline.parent_id || '';
    }
  } catch (err) {
    console.error('Referral commission credit error:', err);
  }
}

function ActiveProductCard({
  userProduct,
  productDef,
}: {
  userProduct: UserProduct;
  productDef: (typeof PRODUCTS)[number];
}) {
  const [remainingMs, setRemainingMs] = useState(() =>
    getRemainingMs(userProduct.endDate)
  );
  const [expired, setExpired] = useState(remainingMs <= 0);

  useEffect(() => {
    if (expired) return;
    const interval = window.setInterval(() => {
      const ms = getRemainingMs(userProduct.endDate);
      setRemainingMs(ms);
      if (ms <= 0) {
        setExpired(true);
        window.clearInterval(interval);
      }
    }, 1000);
    return () => window.clearInterval(interval);
  }, [userProduct.endDate, expired]);

  const percent = getRemainingPercent(userProduct.purchaseDate, userProduct.endDate);
  const totalSec = Math.floor(remainingMs / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  return (
    <div
      className="rounded-2xl overflow-hidden mb-3"
      style={{
        background: expired ? '#151515' : 'linear-gradient(135deg, #1a1100, #201800)',
        border: expired ? '1px solid #333' : '1px solid rgba(201,168,76,0.4)',
      }}
    >
      <div className="flex gap-3 p-4">
        <div className="relative flex-shrink-0">
          <img
            src={BMW_IMAGES[productDef.vip % BMW_IMAGES.length]}
            alt={productDef.name}
            className="w-20 h-20 rounded-xl object-cover"
            style={{
              border: '1px solid #2a2a2a',
              filter: expired ? 'grayscale(1) opacity(0.5)' : 'none',
            }}
          />
          <div className="absolute top-1 left-1 text-[9px] font-black text-black px-1.5 py-0.5 rounded-full gold-gradient">
            VIP{productDef.vip}
          </div>
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between mb-1">
            <h3 className="text-white font-bold text-sm">{productDef.name}</h3>
            {expired ? (
              <span className="flex items-center gap-1 text-[10px] font-semibold text-red-400 px-2 py-0.5 rounded-full" style={{ background: 'rgba(239,68,68,0.1)' }}>
                <XCircle size={10} /> Expired
              </span>
            ) : (
              <span className="flex items-center gap-1 text-[10px] font-semibold text-green-400 px-2 py-0.5 rounded-full" style={{ background: 'rgba(34,197,94,0.1)' }}>
                <CheckCircle size={10} /> Active
              </span>
            )}
          </div>

          <div className="space-y-0.5 mb-2">
            <div className="flex justify-between text-xs">
              <span className="text-gray-500">Daily income:</span>
              <span className="text-[#c9a84c] font-semibold">{formatUGX(productDef.dailyIncome)}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-gray-500">Purchase:</span>
              <span className="text-gray-400">{new Date(userProduct.purchaseDate).toLocaleDateString()}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-gray-500">Expires:</span>
              <span className="text-gray-400">{new Date(userProduct.endDate).toLocaleDateString()}</span>
            </div>
          </div>

          {!expired ? (
            <div className="rounded-xl p-2" style={{ background: 'rgba(0,0,0,0.4)' }}>
              <div className="flex items-center gap-1 mb-1">
                <Timer size={10} className="text-[#c9a84c]" />
                <p className="text-[10px] text-gray-500">Time remaining</p>
              </div>
