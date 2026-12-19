import { Schema, model } from 'mongoose';

/**
 * Platform-wide settings admins can change, stored as a single document.
 * Orders copy the fee rate when they are paid, so changing it never affects
 * existing orders.
 */
export const DEFAULT_PLATFORM_FEE_BPS = 1500; // 15%
export const MAX_PLATFORM_FEE_BPS = 5000; // 50%
/** Fixed amount the brand pays per service at checkout, counted toward the order total */
export const DEFAULT_BOOKING_AMOUNT_PAISE = 500_00; // ₹500
export const MIN_BOOKING_AMOUNT_PAISE = 1_00; // ₹1, Razorpay's minimum
export const MAX_BOOKING_AMOUNT_PAISE = 1_00_000_00; // ₹1,00,000

const settingsSchema = new Schema(
  {
    _id: { type: String, default: 'platform' },
    /** Fee added on top of the service price, in basis points (1500 = 15%) */
    platformFeeBps: { type: Number, required: true, min: 0, max: MAX_PLATFORM_FEE_BPS, default: DEFAULT_PLATFORM_FEE_BPS },
    /** Booking amount per service, in paise */
    bookingAmountPaise: {
      type: Number,
      required: true,
      min: MIN_BOOKING_AMOUNT_PAISE,
      max: MAX_BOOKING_AMOUNT_PAISE,
      default: DEFAULT_BOOKING_AMOUNT_PAISE,
    },
    /** Printed on brands' payment receipts */
    business: {
      legalName: { type: String, trim: true, maxlength: 120 },
      address: { type: String, trim: true, maxlength: 400 },
      email: { type: String, trim: true, maxlength: 120 },
      /** Shown once Influenzaa is GST-registered; GST itself is not charged yet */
      gstin: { type: String, trim: true, uppercase: true, maxlength: 15 },
    },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false },
);

export const PlatformSettingsModel = model('PlatformSettings', settingsSchema, 'platformSettings');

export interface BusinessDetails {
  legalName: string;
  address?: string;
  email?: string;
  gstin?: string;
}

export const DEFAULT_BUSINESS_NAME = 'Influnza';

export interface PlatformSettings {
  platformFeeBps: number;
  bookingAmountPaise: number;
  business: BusinessDetails;
  updatedAt?: Date;
}

type SettingsLean = { platformFeeBps?: number; bookingAmountPaise?: number; business?: { legalName?: string | null; address?: string | null; email?: string | null; gstin?: string | null } | null; updatedAt?: Date } | null;

function settingsView(doc: SettingsLean): PlatformSettings {
  return {
    platformFeeBps: doc?.platformFeeBps ?? DEFAULT_PLATFORM_FEE_BPS,
    bookingAmountPaise: doc?.bookingAmountPaise ?? DEFAULT_BOOKING_AMOUNT_PAISE,
    business: {
      legalName: doc?.business?.legalName || DEFAULT_BUSINESS_NAME,
      address: doc?.business?.address || undefined,
      email: doc?.business?.email || undefined,
      gstin: doc?.business?.gstin || undefined,
    },
    updatedAt: doc?.updatedAt,
  };
}

export async function getPlatformSettings(): Promise<PlatformSettings> {
  return settingsView((await PlatformSettingsModel.findById('platform').lean()) as SettingsLean);
}

export async function updatePlatformSettings(
  patch: { platformFeeBps?: number; bookingAmountPaise?: number; business?: Partial<BusinessDetails> },
  updatedBy: string,
): Promise<PlatformSettings> {
  const { business, ...rest } = patch;
  const set: Record<string, unknown> = { ...rest, updatedBy };
  const unset: Record<string, 1> = {};
  // Empty strings clear a business field
  for (const [field, value] of Object.entries(business ?? {})) {
    if (value) set[`business.${field}`] = value;
    else unset[`business.${field}`] = 1;
  }
  const doc = await PlatformSettingsModel.findByIdAndUpdate(
    'platform',
    { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
    { upsert: true, returnDocument: 'after', runValidators: true, setDefaultsOnInsert: true },
  ).lean();
  return settingsView(doc as SettingsLean);
}

/** Fee for one service price, rounded to whole paise. */
export function feeFor(pricePaise: number, feeBps: number): number {
  return Math.round((pricePaise * feeBps) / 10_000);
}

/**
 * The price brands see and pay for a service: the creator's price with the
 * platform fee already included. Brands are never shown the fee separately.
 */
export function listPriceFor(pricePaise: number, feeBps: number): number {
  return pricePaise + feeFor(pricePaise, feeBps);
}

/**
 * Turns a range of listed prices (what brands filter on) into the range of
 * creator prices with a listed price inside it. listPriceFor never decreases
 * as the price grows, so the bounds are found by stepping from an estimate.
 */
export function creatorPriceRange(feeBps: number, minListed?: number, maxListed?: number): { min?: number; max?: number } {
  const estimate = (listed: number) => Math.max(0, Math.floor((listed * 10_000) / (10_000 + feeBps)));
  let min: number | undefined;
  if (minListed !== undefined) {
    min = estimate(minListed);
    while (listPriceFor(min, feeBps) < minListed) min++;
    while (min > 0 && listPriceFor(min - 1, feeBps) >= minListed) min--;
  }
  let max: number | undefined;
  if (maxListed !== undefined) {
    max = estimate(maxListed);
    while (max > 0 && listPriceFor(max, feeBps) > maxListed) max--;
    while (listPriceFor(max + 1, feeBps) <= maxListed) max++;
  }
  return { min, max };
}

/** What the brand pays at checkout for one service: the booking amount, or the whole total if that is less. */
export function bookingFor(totalPaise: number, bookingAmountPaise: number): number {
  return Math.min(totalPaise, bookingAmountPaise);
}
