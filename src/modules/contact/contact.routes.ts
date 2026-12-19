import { Router } from 'express';
import { z } from 'zod';
import { adminOnly } from '../../middlewares/authenticate';
import { contactLimiter } from '../../middlewares/rateLimiters';
import { parse } from '../../utils/validation';
import { CONTACT_STATUSES, CONTACT_TOPICS } from './contactMessage.model';
import { createContactMessage, getContactInfo, listContactMessages, setContactMessageStatus } from './contact.service';

/** /api/v1/contact: the website's contact page (public). */
export const contactRouter = Router();

const messageSchema = z
  .object({
    name: z.string().trim().min(2, 'Enter your name').max(80, 'Keep your name under 80 characters'),
    email: z.string().trim().toLowerCase().email('Enter a valid email address').max(254),
    phone: z
      .string()
      .trim()
      .max(20)
      .regex(/^[+\d][\d\s-]{6,19}$/, 'Enter a valid phone number')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    topic: z.enum(CONTACT_TOPICS, { error: 'Pick a topic' }),
    message: z.string().trim().min(20, 'Tell us a little more (at least 20 characters)').max(3000, 'Keep your message under 3,000 characters'),
    /** Honeypot: people never fill it; bots often do */
    website: z.string().max(200).optional(),
  })
  .strict();

contactRouter.get('/', async (_req, res) => {
  res.json(await getContactInfo());
});

contactRouter.post('/', contactLimiter, async (req, res) => {
  const { website, ...input } = parse(messageSchema, req.body);
  // Pretend to accept spam so bots do not learn to skip the field
  if (website) {
    res.status(201).json({ message: { id: 'received', createdAt: new Date() } });
    return;
  }
  res.status(201).json(await createContactMessage(input, req));
});

/** /api/v1/admin/contact-messages */
export const adminContactRouter = Router();

const listQuery = z.object({
  status: z.enum(CONTACT_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

adminContactRouter.get('/', ...adminOnly, async (req, res) => {
  res.json(await listContactMessages(parse(listQuery, req.query)));
});

const statusSchema = z
  .object({
    status: z.enum(CONTACT_STATUSES),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();

adminContactRouter.patch('/:id', ...adminOnly, async (req, res) => {
  res.json(await setContactMessageStatus(req.auth!.userId, String(req.params.id), parse(statusSchema, req.body), req));
});
