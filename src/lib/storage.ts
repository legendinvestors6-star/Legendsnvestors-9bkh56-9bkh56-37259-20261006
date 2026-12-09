import type {
  User,
  Transaction,
  RechargeOrder,
  WithdrawOrder,
  UserProduct,
} from '@/types';
import {
  REGISTRATION_BONUS,
  LEVEL1_RATE,
  LEVEL2_RATE,
  LEVEL3_RATE,
} from '@/constants/products';
import { supabase } from './supabase';

const KEYS = {
  USERS: 'legend_users',
  CURRENT_USER: 'legend_current_user',
  TRANSACTIONS: 'legend_transactions',
  RECHARGE_ORDERS: 'legend_recharge_orders',
  WITHDRAW_ORDERS: 'legend_withdraw_orders',
  USER_PRODUCTS: 'legend_user_products',
  GIFT_CODES: 'legend_gift_codes',
  PASSWORD_RESETS: 'legend_password_resets',
  LAST_DAILY_CREDIT: 'legend_last_daily_credit',
};

export interface PasswordResetRequest {
  id: string;
  phone: string;
  newPassword: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  resolvedAt?: string;
  note?: string;
}

export interface GiftCode {
  id: string;
  code: string;
  amount: number;
  usedBy?: string;
  usedAt?: string;
  createdAt: string;
  note?: string;
  expiresAt?: string;
}

function generateId(): string {
  return Math.random().toString(36).slice(2, 11) + Date.now().toString(36);
}

function generateReferralCode(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

const ADMIN_PHONE = '0746085840';

function safeParse<T>(value: string | null, fallback: T): T {
  try {
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function normalizePhoneVariants(phone: string): string[] {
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

function initAdmin(): void {
  const users = getUsers();
  if (!users.some((user: any) => user?.isAdmin)) {
    const admin: User = {
      id: 'admin001',
      phone: ADMIN_PHONE,
      password: '',
      balance: 0,
      cumulativeIncome: 0,
      level: 1,
      referralCode: 'ADMIN000',
      checkInDays: 0,
      createdAt: new Date().toISOString(),
      isAdmin: true,
    } as any;
    saveUsers([...users, admin]);
  }
}

export function getUsers(): User[] {
  const users = safeParse<User[]>(localStorage.getItem(KEYS.USERS), []);
  if (users.length === 0) {
    try {
      const raw = localStorage.getItem('legend_user');
      if (raw) {
        const user = JSON.parse(raw) as any;
        if (user?.id) {
          return [
            {
              id: user.id,
              phone: user.phone,
              password: user.password || '',
              balance: Number(user.balance || 0),
              cumulativeIncome: Number(user.cumulativeIncome || 0),
              level: user.level || 1,
              referralCode: user.referral_code || user.referralCode || '',
              referredBy: user.referred_by || user.referredBy || undefined,
              checkInDays: user.checkInDays || 0,
              lastCheckIn: user.lastCheckIn || undefined,
              createdAt: user.created_at || new Date().toISOString(),
              isAdmin: user.phone === ADMIN_PHONE || user.is_admin || user.isAdmin || false,
              bankCard: user.bankCard || null,
            } as User,
          ];
        }
      }
    } catch {}
  }
  return users;
}

export function saveUsers(users: User[]): void {
  localStorage.setItem(KEYS.USERS, JSON.stringify(users));
}

export function getCurrentUser(): User | null {
  try {
    const raw = localStorage.getItem('legend_user');
    if (raw) {
      const user: any = JSON.parse(raw);
      if (!user?.id) return null;
      return {
        id: user.id,
        phone: user.phone,
        password: user.password || '',
        balance: Number(user.balance || 0),
        cumulativeIncome: Number(user.cumulativeIncome || 0),
        level: user.level || 1,
        referralCode: user.referral_code || user.referralCode || '',
        referredBy: user.referred_by || user.referredBy || undefined,
        checkInDays: user.checkInDays || 0,
        lastCheckIn: user.lastCheckIn || undefined,
        createdAt: user.created_at || new Date().toISOString(),
        isAdmin: user.phone === ADMIN_PHONE || user.is_admin || user.isAdmin || false,
        bankCard: user.bankCard || null,
      } as User;
    }
    const id = localStorage.getItem(KEYS.CURRENT_USER);
    if (!id) return null;
    return getUsers().find(user => user.id === id) || null;
  } catch {
    return null;
  }
}

export function setCurrentUser(user: any): void {
  if (!user) {
    localStorage.removeItem('legend_user');
    localStorage.removeItem(KEYS.CURRENT_USER);
  } else if (typeof user === 'string') {
    localStorage.setItem(KEYS.CURRENT_USER, user);
  } else {
    localStorage.setItem('legend_user', JSON.stringify(user));
    if (user.id) {
      localStorage.setItem(KEYS.CURRENT_USER, user.id);
    }
  }
}

export function updateUser(userId: string, updates: Partial<User>): User | null {
  try {
    const raw = localStorage.getItem('legend_user');
    if (raw) {
      const current = JSON.parse(raw) as any;
      if (current.id === userId) {
        const updated = {
          ...current,
          ...updates,
          balance: updates.balance ?? current.balance,
          checkInDays: updates.checkInDays ?? current.checkInDays,
          cumulativeIncome: updates.cumulativeIncome ?? current.cumulativeIncome,
          lastCheckIn: updates.lastCheckIn ?? current.lastCheckIn,
        } as any;
        if (updates.referralCode) {
          updated.referral_code = updates.referralCode;
        }
        localStorage.setItem('legend_user', JSON.stringify(updated));
        const users = safeParse<User[]>(localStorage.getItem(KEYS.USERS), []);
        const index = users.findIndex(user => user.id === userId);
        if (index < 0) {
          users.push(updated as any);
        } else {
          users[index] = { ...users[index], ...updates } as any;
        }
        saveUsers(users);
        return updated as User;
      }
    }
  } catch {}
  const users = getUsers();
  const index = users.findIndex(user => user.id === userId);
  if (index < 0) {
    const current = getCurrentUser();
    if (current?.id === userId) {
      const merged = { ...current, ...updates } as User;
      saveUsers([...users, merged]);
      return merged;
    }
    return null;
  }
  users[index] = { ...users[index], ...updates };
  saveUsers(users);
  return users[index];
}

export function formatUGX(amount: number): string {
  try {
    return `UGX ${(Number(amount) || 0).toLocaleString()}`;
  } catch {
    return `UGX ${amount}`;
  }
}

async function findRealUserId(
  userId: string,
  phone?: string,
): Promise<{ id: string; balance: number; phone: string } | null> {
  if (userId) {
    const p1 = await supabase
      .from('platform_users')
      .select('id, wallet_balance, balance, phone')
      .eq('id', userId)
      .maybeSingle();
    if (p1.data) {
      return {
        id: String(p1.data.id),
        balance: Number(p1.data.wallet_balance ?? p1.data.balance ?? 0),
        phone: String(p1.data.phone || phone || ''),
      };
    }
    const p2 = await supabase
      .from('users')
      .select('id, balance, phone')
      .eq('id', userId)
      .maybeSingle();
    if (p2.data) {
      return {
        id: String(p2.data.id),
        balance: Number(p2.data.balance || 0),
        phone: String((p2.data as any).phone || phone || ''),
      };
    }
  }

  if (phone) {
    const variants = normalizePhoneVariants(phone);
    const p3 = await supabase
      .from('platform_users')
      .select('id, wallet_balance, balance, phone')
      .in('phone', variants)
      .limit(1)
      .maybeSingle();
    if (p3.data) {
      return {
        id: String(p3.data.id),
        balance: Number(p3.data.wallet_balance ?? p3.data.balance ?? 0),
        phone: String(p3.data.phone || phone),
      };
    }
    const p4 = await supabase
      .from('users')
      .select('id, balance, phone')
      .in('phone', variants)
      .limit(1)
      .maybeSingle();
    if (p4.data) {
      return {
        id: String(p4.data.id),
        balance: Number(p4.data.balance || 0),
        phone: String((p4.data as any).phone || phone),
      };
    }
  }
  return null;
}

export async function getFreshBalanceFromSupabase(
  userId: string,
  phone: string,
): Promise<number | null> {
  if (!userId && !phone) return null;
  try {
    const found = await findRealUserId(userId, phone);
    if (found) return found.balance;
    return null;
  } catch (error) {
    console.error('Balance lookup failed:', error);
    return null;
  }
}

export function registerUser(
  phone: string,
  password: string,
  referralCode?: string,
): { success: boolean; message: string; user?: User } {
  initAdmin();
  const users = getUsers();
  if (users.some(user => user.phone === phone)) {
    return { success: false, message: 'Phone number already registered' };
  }
  let referredBy: string | undefined;
  if (referralCode) {
    const referrer = users.find(
      user => user.referralCode === referralCode.toUpperCase(),
    );
    if (referrer) referredBy = referrer.id;
  }
  const newUser: User = {
    id: generateId(),
    phone,
    password,
    balance: REGISTRATION_BONUS,
    cumulativeIncome: 0,
    level: 1,
    referralCode: generateReferralCode(),
    referredBy,
    checkInDays: 0,
    createdAt: new Date().toISOString(),
    isAdmin: false,
  } as any;
  saveUsers([...users, newUser]);
  setCurrentUser(newUser);
  addTransaction({
    userId: newUser.id,
    type: 'bonus',
    amount: REGISTRATION_BONUS,
    status: 'completed',
    description: `Registration bonus - ${formatUGX(REGISTRATION_BONUS)}`,
  } as any);
