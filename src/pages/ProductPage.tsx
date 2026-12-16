import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShoppingBag,
  Clock,
  CheckCircle,
  XCircle,
  Timer,
} from 'lucide-react';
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
  'https://images.unsplash.com/photo-1603584173870-7f23fdae1b7a?w=120&h=120&fit=crop',
  'https://images.unsplash.com/photo-1494976388531-d1058494cdd8?w=120&h=120&fit=crop',
  'https://images.unsplash.com/photo-1544636331-e26879cd4d9b?w=120&h=120&fit=crop',
  'https://images.unsplash.com/photo-1533473359331-0135ef1b58bf?w=120&h=120&fit=crop',
];

function getRemainingMs(endDate: string): number {
  return Math.max(0, new Date(endDate).getTime() - Date.now());
}

function getRemainingPercent(
  purchaseDate: string,
  endDate: string,
): number {
  const total =
    new Date(endDate).getTime() -
    new Date(purchaseDate).getTime();

  if (!Number.isFinite(total) || total <= 0) return 0;

  const elapsed =
    Date.now() - new Date(purchaseDate).getTime();

  return Math.max(
    0,
    Math.min(100, ((total - elapsed) / total) * 100),
  );
}

function getPhoneVariants(phone: string): string[] {
  const digits = String(phone || '').replace(/\D/g, '');
  const national = digits.startsWith('256')
    ? digits.slice(3)
    : digits.startsWith('0')
      ? digits.slice(1)
      : digits;

  return national
    ? Array.from(
        new Set([
          phone,
          national,
          `0${national}`,
          `256${national}`,
          `+256${national}`,
        ]),
      )
    : [phone].filter(Boolean);
}

async function creditReferralCommissions(
  buyerId: string,
  buyerPhone: string,
  productPrice: number,
) {
  try {
    const rates: Record<number, number> = {
      1: 0.27,
      2: 0.02,
      3: 0.01,
    };

    const variants = getPhoneVariants(buyerPhone);
    let buyerRow: any = null;

    if (buyerId) {
      const { data } = await supabase
        .from('platform_users')
        .select('*')
        .eq('id', buyerId)
        .maybeSingle();

      buyerRow = data;
    }

    if (!buyerRow && variants.length > 0) {
      const { data } = await supabase
        .from('platform_users')
        .select('*')
        .in('phone', variants)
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

    let currentRefId =
      buyerRow.referrer_id || buyerRow.parent_id || '';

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
        const refString = String(currentRefCode).trim();

        const { data: byCode } = await supabase
          .from('platform_users')
          .select('*')
          .eq('referral_code', refString)
          .maybeSingle();

        upline = byCode;

        if (!upline) {
          const { data: byPhone } = await supabase
            .from('platform_users')
            .select('*')
            .in('phone', getPhoneVariants(refString))
            .limit(1)
            .maybeSingle();

          upline = byPhone;
        }
      }

      if (
        !upline ||
        String(upline.id) === String(buyerRow.id)
      ) {
        break;
      }

      const commissionAmount = Math.floor(
        productPrice * (rates[level] || 0),
      );

      if (commissionAmount > 0) {
        const thirtySecondsAgo = new Date(
          Date.now() - 30_000,
        ).toISOString();

        const { data: recentTransactions } = await supabase
          .from('transactions')
          .select('id')
          .eq('user_id', upline.id)
          .in('type', ['referral', 'commission'])
          .eq('amount', commissionAmount)
          .gte('created_at', thirtySecondsAgo)
          .limit(1);

        if (
          !recentTransactions ||
          recentTransactions.length === 0
        ) {
          const newBalance =
            Number(upline.balance || 0) + commissionAmount;
          const newCumulative =
            Number(upline.cumulative_income || 0) +
            commissionAmount;
          const newTotalCommission =
            Number(upline.total_commission || 0) +
            commissionAmount;

          await supabase
            .from('platform_users')
            .update({
              balance: newBalance,
              wallet_balance: newBalance,
              cumulative_income: newCumulative,
              total_commission: newTotalCommission,
            })
            .eq('id', upline.id);

          if (upline.phone) {
            const { data: userRow } = await supabase
              .from('users')
              .select('id,balance,cumulative_income')
              .in('phone', getPhoneVariants(upline.phone))
              .limit(1)
              .maybeSingle();

            if (userRow) {
              await supabase
                .from('users')
                .update({
                  balance:
                    Number(userRow.balance || 0) +
                    commissionAmount,
                  cumulative_income:
                    Number(userRow.cumulative_income || 0) +
                    commissionAmount,
                })
                .eq('id', userRow.id);
            }
          }

          await supabase.from('transactions').insert({
            user_id: upline.id,
            type: 'referral',
            amount: commissionAmount,
            description: `Level ${level} referral commission from ${
              buyerRow.phone || buyerPhone
            }`,
            status: 'completed',
          });

          try {
            await supabase.from('commissions').insert({
              user_id: upline.id,
              from_user_id: buyerRow.id,
              level,
              amount: commissionAmount,
            });
          } catch {
            // Ignore optional commission-table errors.
          }
        }
      }

      currentRefCode =
        upline.referred_by ||
        upline.referrer_code ||
        upline.invite_code ||
        upline.invited_by ||
        upline.parent_code ||
        '';

      currentRefId =
        upline.referrer_id || upline.parent_id || '';
    }
  } catch (error) {
    console.error(
      'Referral commission credit error:',
      error,
    );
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
    getRemainingMs(userProduct.endDate),
  );
  const [expired, setExpired] = useState(remainingMs <= 0);

  useEffect(() => {
    if (expired) return;

    const interval = window.setInterval(() => {
      const milliseconds = getRemainingMs(userProduct.endDate);
      setRemainingMs(milliseconds);

      if (milliseconds <= 0) {
        setExpired(true);
        window.clearInterval(interval);
      }
    }, 1000);

    return () => window.clearInterval(interval);
  }, [userProduct.endDate, expired]);

  const percent = getRemainingPercent(
    userProduct.purchaseDate,
    userProduct.endDate,
  );
  const totalSeconds = Math.floor(remainingMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return (
    <div
      className="rounded-2xl overflow-hidden mb-3"
      style={{
        background: expired
          ? '#151515'
          : 'linear-gradient(135deg, #1a1100, #201800)',
        border: expired
          ? '1px solid #333'
          : '1px solid rgba(201,168,76,0.4)',
      }}
    >
      <div className="flex gap-3 p-4">
        <div className="relative flex-shrink-0">
          <img
            src={
              BMW_IMAGES[
                productDef.vip % BMW_IMAGES.length
              ]
            }
            alt={productDef.name}
            className="w-20 h-20 rounded-xl object-cover"
            style={{
              border: '1px solid #2a2a2a',
              filter: expired
                ? 'grayscale(1) opacity(0.5)'
                : 'none',
            }}
          />

          <div className="absolute top-1 left-1 text-[9px] font-black text-black px-1.5 py-0.5 rounded-full gold-gradient">
            VIP{productDef.vip}
          </div>
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between mb-1">
            <h3 className="text-white font-bold text-sm">
              {productDef.name}
            </h3>

            {expired ? (
              <span
                className="flex items-center gap-1 text-[10px] font-semibold text-red-400 px-2 py-0.5 rounded-full"
                style={{
                  background: 'rgba(239,68,68,0.1)',
                }}
              >
                <XCircle size={10} /> Expired
              </span>
            ) : (
              <span
                className="flex items-center gap-1 text-[10px] font-semibold text-green-400 px-2 py-0.5 rounded-full"
                style={{
                  background: 'rgba(34,197,94,0.1)',
                }}
              >
                <CheckCircle size={10} /> Active
              </span>
            )}
          </div>

          <div className="space-y-0.5 mb-2">
            <div className="flex justify-between text-xs">
              <span className="text-gray-500">
                Daily income:
              </span>
              <span className="text-[#c9a84c] font-semibold">
                {formatUGX(productDef.dailyIncome)}
              </span>
            </div>

            <div className="flex justify-between text-xs">
              <span className="text-gray-500">Purchase:</span>
              <span className="text-gray-400">
                {new Date(
                  userProduct.purchaseDate,
                ).toLocaleDateString()}
              </span>
            </div>

            <div className="flex justify-between text-xs">
              <span className="text-gray-500">Expires:</span>
              <span className="text-gray-400">
                {new Date(
                  userProduct.endDate,
                ).toLocaleDateString()}
              </span>
            </div>
          </div>

          {!expired ? (
            <div
              className="rounded-xl p-2"
              style={{
                background: 'rgba(0,0,0,0.4)',
              }}
            >
              <div className="flex items-center gap-1 mb-1">
                <Timer
                  size={10}
                  className="text-[#c9a84c]"
                />
                <p className="text-[10px] text-gray-500">
                  Time remaining
                </p>
              </div>

              <div className="h-1.5 rounded-full bg-gray-800 overflow-hidden">
                <div
                  className="h-full rounded-full gold-gradient"
                  style={{ width: `${percent}%` }}
                />
              </div>

              <p className="mt-1 text-xs font-semibold text-white">
                {days}d {hours}h {minutes}m {seconds}s
              </p>
            </div>
          ) : (
            <p className="text-xs text-gray-500">
              This product term has ended.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ProductPage() {
  const navigate = useNavigate();
  const [currentUser, setCurrentUser] =
    useState(getCurrentUser());
  const [userProducts, setUserProducts] =
    useState<UserProduct[]>([]);
  const [buying, setBuying] =
    useState<number | null>(null);
  const [showMyProducts, setShowMyProducts] =
    useState(false);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        let user = getCurrentUser();

        if (!user) {
          navigate('/login');
          return;
        }

        const freshBalance =
          await getFreshBalanceFromSupabase(
            user.id,
            user.phone,
          );

        if (cancelled) return;

        if (
          freshBalance !== null &&
          freshBalance !== Number(user.balance || 0)
        ) {
          user = {
            ...user,
            balance: freshBalance,
          };

          localStorage.setItem(
            'legend_user',
            JSON.stringify(user),
          );
        }

        const products = await getUserProductsAsync(
          user.id,
          user.phone,
        );

        if (cancelled) return;

        setCurrentUser(user);
        setUserProducts(products);

        if (products.length > 0) {
          setShowMyProducts(true);
        }
      } catch (error) {
        console.error(
          'Failed to load product page:',
          error,
        );

        if (!cancelled) {
          toast.error(
            'Could not load your account or products',
          );
        }
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, [navigate]);

  const normalizedProducts = userProducts.map((product) => {
    const endDate =
      product.endDate ||
      new Date(
        new Date(product.purchaseDate).getTime() +
          30 * 24 * 60 * 60 * 1000,
      ).toISOString();

    return {
      ...product,
      endDate,
      status:
        getRemainingMs(endDate) <= 0
          ? ('expired' as const)
          : product.status,
    };
  });

  const activeProducts = normalizedProducts.filter(
    (product) => product.status === 'active',
  );

  const expiredProducts = normalizedProducts.filter(
    (product) => product.status === 'expired',
  );

  const handleBuy = async (
  productId: number,
  price: number,
  dailyIncome: number,
  term: number,
  vip: number,
) => {
  if (!currentUser || buying !== null) return;

if (!currentUser.id) {
  toast.error('Not logged in as this user - please login again');
  navigate('/login');
  return;
}

if (!confirm(`Buy VIP${vip} for ${formatUGX(price)}?`)) {
  return;
}

  setBuying(productId);

  try {
    const phone =
      currentUser.phone ||
      (currentUser as any).phone_number ||
      '';
    const variants = getPhoneVariants(phone);

    let platformRow: any = null;
    let userRow: any = null;

    if (currentUser.id) {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(currentUser.id || ''));
  
  const pById = isUuid
    ? await supabase.from('platform_users').select('*').eq('id', currentUser.id).maybeSingle()
    : { data: null };
  const uById = await supabase.from('users').select('*').eq('id', currentUser.id).maybeSingle();
  
  platformRow = pById.data;
  userRow = uById.data;
    }

    if (!platformRow && variants.length > 0) {
      const { data } = await supabase
        .from('platform_users')
        .select('*')
        .in('phone', variants)
        .limit(1)
        .maybeSingle();
      platformRow = data;
    }

    if (!userRow && variants.length > 0) {
      const { data } = await supabase
        .from('users')
        .select('*')
        .in('phone', variants)
        .limit(1)
        .maybeSingle();
      userRow = data;
    }

    const account = platformRow || userRow;
    if (!account) {
      toast.error('Account not found in database. Please log in again.');
      return;
    }

    const liveBalance = Number(
      platformRow?.wallet_balance ??
        platformRow?.balance ??
        userRow?.balance ??
        0,
    );

    if (liveBalance < price) {
      toast.error(`Insufficient balance (${formatUGX(liveBalance)})`);
      return;
    }

    const newBalance = liveBalance - price;
    const now = new Date();
    const endDate = new Date(
      now.getTime() + term * 24 * 60 * 60 * 1000,
    );

    if (platformRow) {
      const { error } = await supabase
        .from('platform_users')
        .update({
          balance: newBalance,
          wallet_balance: newBalance,
        })
        .eq('id', platformRow.id);

      if (error) {
        toast.error(`Balance update failed: ${error.message}`);
        return;
      }
    }

    if (userRow) {
      const { error } = await supabase
        .from('users')
        .update({ balance: newBalance })
        .eq('id', userRow.id);

      if (error && !platformRow) {
        toast.error(`Balance update failed: ${error.message}`);
        return;
      }
    }

    const primaryId = String(userRow?.id || platformRow?.id);
    const secondaryId = String(platformRow?.id || userRow?.id);

        let { error: prodErr } = await supabase
      .from('user_products')
      .insert({
        user_id: primaryId,
        product_id: String(productId),
        price,
        daily_income: dailyIncome,
        term: term,
        purchase_date: now.toISOString(),
        end_date: endDate.toISOString(),
        status: 'active',
      });

    let activeUserId = primaryId;

    if (prodErr && secondaryId !== primaryId) {
      const retry = await supabase
        .from('user_products')
        .insert({
          user_id: secondaryId,
          product_id: String(productId),
          price,
          daily_income: dailyIncome,
          term: term,
          purchase_date: now.toISOString(),
          end_date: endDate.toISOString(),
          status: 'active',
        });
      prodErr = retry.error;
      if (!prodErr) {
        activeUserId = secondaryId;
      }
    }

    if (prodErr) {
      if (platformRow) {
        await supabase
          .from('platform_users')
          .update({
            balance: liveBalance,
            wallet_balance: liveBalance,
          })
          .eq('id', platformRow.id);
      }
      if (userRow) {
        await supabase
          .from('users')
          .update({ balance: liveBalance })
          .eq('id', userRow.id);
      }
      toast.error(`Product insert failed: ${prodErr.message}`);
      return;
    } // <-- THIS } was missing - this is why it said Expected "finally"

    await supabase.from('transactions').insert({
      user_id: activeUserId,
      type: 'purchase',
      amount: price,
      status: 'completed',
      description: `Purchased VIP${vip} - ${formatUGX(price)} - New ${formatUGX(newBalance)}`,
      created_at: now.toISOString(),
    });

    const syncedUser = {
      ...currentUser,
      id: activeUserId,
      phone: account.phone || phone,
      balance: newBalance,
    };
    localStorage.setItem('legend_user', JSON.stringify(syncedUser));
    setCurrentUser(syncedUser);

    await creditReferralCommissions(
      String(platformRow?.id || activeUserId),
      syncedUser.phone,
      price,
    );

    const nextProducts = await getUserProductsAsync(
      activeUserId,
      syncedUser.phone,
    );
    setUserProducts(nextProducts);
    setShowMyProducts(true);

    toast.success(
      `VIP${vip} purchased! New balance ${formatUGX(newBalance)}`,
      { duration: 6000 },
    );
  } catch (error: any) {
    console.error('Product purchase failed:', error);
    toast.error(error?.message || 'Purchase failed');
  } finally {
    setBuying(null);
  }
};

if (!currentUser) return null;

  return (
    <AppLayout>
      <div className="px-4 pt-4 pb-2">
        <h1 className="text-white text-xl font-black flex items-center gap-2">
          <span className="w-1 h-6 gold-gradient rounded-full inline-block" />
          Product Center
        </h1>
      </div>

      <div
        className="mx-4 mb-3 rounded-2xl p-4 grid grid-cols-2 gap-3"
        style={{
          background: '#151515',
          border: '1px solid rgba(201,168,76,0.2)',
        }}
      >
        <div>
          <p className="text-3xl font-black text-[#c9a84c]">
            {activeProducts.length}
          </p>
          <button
            type="button"
            onClick={() =>
              setShowMyProducts(!showMyProducts)
            }
            className="text-gray-500 text-xs flex items-center gap-1"
          >
            My products {showMyProducts ? '▲' : '▼'}
          </button>
        </div>

        <div className="text-right">
          <p className="text-xl font-black text-[#c9a84c]">
            {formatUGX(currentUser.balance)}
          </p>
          <p className="text-gray-500 text-xs">
            My income {'>'}
          </p>
        </div>
      </div>

      {showMyProducts &&
        normalizedProducts.length > 0 && (
          <div className="px-4 mb-4">
            <div className="flex items-center gap-2 mb-3">
              <Clock
                size={14}
                className="text-[#c9a84c]"
              />
              <h3 className="text-white font-bold text-sm">
                My Products
              </h3>

              {expiredProducts.length > 0 && (
                <span
                  className="text-[10px] text-red-400 px-2 py-0.5 rounded-full"
                  style={{
                    background: 'rgba(239,68,68,0.1)',
                  }}
                >
                  {expiredProducts.length} expired
                </span>
              )}
            </div>

            {normalizedProducts.map((userProduct) => {
              const productDef = PRODUCTS.find(
                (product) =>
                  product.id === userProduct.productId,
              );

              if (!productDef) return null;

              return (
                <ActiveProductCard
                  key={userProduct.id}
                  userProduct={userProduct}
                  productDef={productDef}
                />
              );
            })}
          </div>
        )}

      {showMyProducts &&
        normalizedProducts.length === 0 && (
          <div
            className="px-4 mb-4 rounded-2xl p-4 text-center"
            style={{
              background: '#151515',
              border: '1px dashed #333',
            }}
          >
            <p className="text-gray-500 text-sm">
              No products yet - buy one below
            </p>
          </div>
        )}

      <div className="px-4">
        <div className="flex items-center gap-2 mb-3">
          <ShoppingBag
            size={14}
            className="text-[#c9a84c]"
          />
          <h3 className="text-white font-bold text-sm">
            Available Products
          </h3>
        </div>
      </div>

      <div className="px-4 space-y-3 pb-4">
        // BEFORE - you found this:
{PRODUCTS.map((product, index) => (

// AFTER:
{productsWithStats.map((product, index) => (
          <div
            key={product.id}
            className="rounded-2xl overflow-hidden"
            style={{
              background: '#151515',
              border: '1px solid #2a2a2a',
            }}
          >
            <div className="flex gap-3 p-4">
              <div className="relative flex-shrink-0">
                <img
                  src={
                    BMW_IMAGES[
                      index % BMW_IMAGES.length
                    ]
                  }
                  alt={product.name}
                  className="w-24 h-24 rounded-xl object-cover"
                  style={{
                    border: '1px solid #2a2a2a',
                  }}
                />
                <div className="absolute top-1 left-1 text-[9px] font-black text-black px-1.5 py-0.5 rounded-full gold-gradient">
                  VIP{product.vip}
                </div>
              </div>

              <div className="flex-1 min-w-0">
                <h3 className="text-white font-bold text-sm mb-2">
                  {product.name}
                </h3>

                <p className="text-[#c9a84c] font-black text-lg">
                  {formatUGX(product.price)}
                </p>

                <div className="mt-1 space-y-0.5">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-500">
                      Term:
                    </span>
                    <span className="text-white font-medium">
                      {product.term}-day
                    </span>
                  </div>

                  <div className="flex justify-between text-xs">
                    <span className="text-gray-500">
                      Daily income:
                    </span>
                    <span className="text-[#c9a84c] font-semibold">
                      {formatUGX(product.dailyIncome)}
                    </span>
                  </div>

                  <div className="flex justify-between text-xs">
                    <span className="text-gray-500">
                      Total income:
                    </span>
                    <span className="text-white font-medium">
                      {formatUGX(product.totalIncome)}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() =>
                handleBuy(
                  product.id,
                  product.price,
                  product.dailyIncome,
                  product.term,
                  product.vip,
                )
              }
              disabled={buying !== null}
              className="w-full py-3.5 font-bold text-black text-sm gold-gradient disabled:opacity-60 flex items-center justify-center gap-2"
            >
              <ShoppingBag size={16} />
              {buying === product.id
                ? 'Processing...'
                : 'BUY NOW'}
            </button>
          </div>
        ))}
      </div>
    </AppLayout>
  );
              }
 
