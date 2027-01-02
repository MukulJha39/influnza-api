import { z } from 'zod';
import { emailSchema } from '../../utils/validation';
import { ADDRESS_MAX_LENGTH, GENDERS } from './creatorProfile.model';
import { normalizeCity } from './creatorProfile.service';

/** A city or district name, title-cased. */
const placeSchema = (message: string) =>
  z
    .string({ error: message })
    .trim()
    .regex(/^[\p{L}][\p{L} .'-]{1,59}$/u, message)
    .transform(normalizeCity);

/**
 * The details a creator gives when registering, also editable on the profile.
 * Only the city is public: gender, address, district and email are for the
 * creator and admins.
 */
export const creatorDetailFields = {
  gender: z.enum(GENDERS, { error: 'Pick an option' }),
  address: z
    .string({ error: 'Enter your address' })
    .trim()
    .min(5, 'Enter your full address')
    .max(ADDRESS_MAX_LENGTH, `Keep it under ${ADDRESS_MAX_LENGTH} characters`),
  city: placeSchema('Enter a valid city name'),
  district: placeSchema('Enter a valid district name'),
  email: emailSchema,
};
