import { Router } from 'express';
import type { QueryFilter } from 'mongoose';
import { z } from 'zod';
import { adminOnly } from '../../middlewares/authenticate';
import { escapeRegex, parse } from '../../utils/validation';
import { ROLES, USER_STATUSES, UserModel, type User } from '../users/user.model';

const router = Router();

const listQuery = z.object({
  role: z.enum(ROLES).optional(),
  status: z.enum(USER_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/** Paginated user list with role / status filters and name, phone or email search. */
router.get('/', ...adminOnly, async (req, res) => {
  const { role, status, q, page, limit } = parse(listQuery, req.query);

  const filter: QueryFilter<User> = {};
  if (role) filter.role = role;
  if (status) filter.status = status;
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    const digits = q.replace(/\D/g, '');
    filter.$or = [
      { name: pattern },
      { email: pattern },
      ...(digits.length >= 3 ? [{ phone: new RegExp(escapeRegex(digits)) }] : []),
    ];
  }

  const [users, total] = await Promise.all([
    UserModel.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    UserModel.countDocuments(filter),
  ]);

  res.json({
    data: users.map((user) => user.toJSON()),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
});

export default router;
