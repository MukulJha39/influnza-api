/**
 * Generates the human-readable API reference and the Postman collection from
 * src/openapi.yaml, which is the single source of truth for every endpoint.
 *
 *   npm run docs:api          write docs/api-reference.md and postman/*.json
 *   npm run docs:api -- --check   exit 1 if the generated files are out of date
 *
 * src/docs/apiDocs.test.ts fails when a route is missing from openapi.yaml or
 * when these files were not regenerated, so they cannot drift from the code.
 *
 * Postman-only details (example bodies that use variables, scripts that save
 * tokens and ids) live in the maps below.
 */
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

type Json = Record<string, unknown>;
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const METHODS: Method[] = ['get', 'post', 'put', 'patch', 'delete'];

const API_ROOT = path.resolve(__dirname, '..', '..');
export const SPEC_PATH = path.join(API_ROOT, 'src', 'openapi.yaml');
export const OUTPUTS = {
  markdown: path.join(API_ROOT, 'docs', 'api-reference.md'),
  collection: path.join(API_ROOT, 'postman', 'Influenzaa.postman_collection.json'),
  environment: path.join(API_ROOT, 'postman', 'Influenzaa.local.postman_environment.json'),
};

// ---------------------------------------------------------------------------
// Postman-specific data. Keys are "METHOD /path" exactly as in openapi.yaml.
// ---------------------------------------------------------------------------

/** Request bodies using Postman variables. Other bodies are built from the schema. */
const BODIES: Record<string, unknown> = {
  'POST /auth/register': { role: 'creator', name: 'Test Creator', email: '{{creatorEmail}}' },
  'POST /auth/login': { email: '{{creatorEmail}}' },
  'POST /auth/verify-otp': { email: '{{creatorEmail}}', purpose: 'register', code: '{{otpCode}}' },
  'POST /auth/complete-signup': { signupToken: '{{signupToken}}', role: 'creator', name: 'Test Creator', email: '{{creatorEmail}}', gender: 'female', address: '12 Hill Road, Bandra West', city: 'Mumbai', district: 'Mumbai Suburban' },
  'POST /admin/auth/login': { email: '{{adminEmail}}', password: '{{adminPassword}}' },
  'POST /creators/me/manual-verification': {
    instagramHandle: '@your.handle',
    followersClaimed: 12000,
    note: 'Insights screenshots available on request',
  },
  'PUT /creators/me': {
    bio: 'I create honest fashion and travel Reels for young Indian audiences, mostly in Hindi and English.',
    nicheIds: ['{{nicheId}}'],
    city: 'Mumbai',
    state: 'Maharashtra',
    languages: ['Hindi', 'English'],
    gender: 'female',
    address: '12 Hill Road, Bandra West',
    district: 'Mumbai Suburban',
  },
  'POST /creator-services': {
    categoryId: '{{categoryId}}',
    title: '30-second product Reel',
    description: 'One Reel with voiceover, posted on my profile, with 30 days of usage rights.',
    pricePaise: 250000,
    deliveryDays: 5,
    revisionsIncluded: 1,
  },
  'PUT /creator-services/{id}': { pricePaise: 300000, deliveryDays: 7 },
  'PATCH /creator-services/{id}/status': { status: 'paused' },
  'PATCH /admin/creators/{id}/verification': { decision: 'approve' },
  'PATCH /admin/creators/{id}/status': { action: 'approve' },
  'POST /admin/catalog/niches': { slug: 'cricket', name: 'Cricket' },
  'PATCH /admin/catalog/niches/{id}': { active: false },
  'POST /admin/catalog/service-categories': {
    slug: 'youtube-short',
    name: 'YouTube Short',
    description: 'A short vertical video on YouTube',
    minPricePaise: 50000,
    maxPricePaise: 50000000,
  },
  'PATCH /admin/catalog/service-categories/{id}': { maxPricePaise: 40000000 },
  'POST /cart/items': { serviceId: '{{listedServiceId}}' },
  'POST /checkout': {
    brief: {
      requirements: 'A 30-second Reel showing our new monsoon jacket outdoors. Mention the 20% launch offer.',
      links: ['https://example.com/monsoon-jacket'],
    },
  },
  'POST /checkout/{id}/verify': {
    razorpayOrderId: '{{razorpayOrderId}}',
    razorpayPaymentId: 'pay_XXXXXXXXXXXXXX',
    razorpaySignature: '<from Razorpay Checkout>',
  },
  'POST /orders/{id}/decline': { note: 'Fully booked this month' },
  'POST /orders/{id}/drafts': { uploadIds: ['{{uploadId}}'], url: 'https://drive.google.com/file/d/your-draft', note: 'First cut, 32 seconds' },
  'POST /orders/{id}/uploads': { fileName: 'reel-draft.mp4', contentType: 'video/mp4', sizeBytes: 1048576 },
  'POST /orders/{id}/dispute': {
    reason: 'not_delivered',
    description: 'The draft was due three days ago and the creator has not replied to messages.',
    links: [],
  },
  'POST /orders/{id}/dispute/messages': { text: 'Here is the chat history with the creator.', links: [] },
  'POST /orders/{id}/review': { rating: 5, comment: 'Great reel, delivered early.' },
  'POST /admin/disputes/{id}/messages': { text: 'Please share the draft within two days.', links: [] },
  'POST /admin/disputes/{id}/resolve': { outcome: 'continue', note: 'The creator will deliver within two days.' },
  'PATCH /admin/reviews/{id}': { hidden: true, reason: 'Contains personal contact details' },
  'POST /campaigns': {
    title: 'Monsoon jacket launch reel',
    categoryId: '{{categoryId}}',
    description: 'A 30-second outdoor Reel showing our new monsoon jacket in the rain. Tag @ourbrand and mention free shipping.',
    links: ['https://example.com/monsoon-jacket'],
    nicheIds: ['{{nicheId}}'],
    city: 'Mumbai',
    languages: ['Hindi', 'English'],
    budgetMinPaise: 500000,
    budgetMaxPaise: 1500000,
    applyBy: '2030-01-31T18:30:00.000Z',
    creatorsNeeded: 2,
  },
  'PUT /campaigns/mine/{id}': {
    title: 'Monsoon jacket launch reel',
    categoryId: '{{categoryId}}',
    description: 'A 30-second outdoor Reel showing our new monsoon jacket in the rain. Tag @ourbrand and mention free shipping.',
    applyBy: '2030-01-31T18:30:00.000Z',
    creatorsNeeded: 1,
  },
  'PATCH /campaigns/applications/{id}': { status: 'shortlisted' },
  'POST /campaigns/open/{id}/applications': {
    pricePaise: 800000,
    deliveryDays: 5,
    revisionsIncluded: 1,
    pitch: 'I shoot rainy-day fashion Reels every week for 50k followers in Mumbai.',
  },
  'PUT /campaigns/my-applications/{id}': {
    pricePaise: 750000,
    deliveryDays: 5,
    revisionsIncluded: 1,
    pitch: 'I shoot rainy-day fashion Reels every week for 50k followers in Mumbai.',
  },
  'POST /admin/campaigns/{id}/review': { decision: 'approve' },
  'POST /admin/campaigns/{id}/close': { reason: 'Asks creators for contact details outside the platform.' },
  'PUT /brands/me': { name: 'Acme Rainwear', about: 'Rainwear for city life.', website: 'https://example.com', city: 'Mumbai', nicheIds: ['{{nicheId}}'] },
  'POST /uploads/images': { purpose: 'campaign_cover', fileName: 'cover.jpg', contentType: 'image/jpeg', sizeBytes: 204800 },
  'POST /engagement/{type}/{id}/comments': { body: 'Love this brief! Is travel covered?' },
  'POST /engagement/comments/{id}/report': { reason: 'spam' },
  'PATCH /admin/comments/{id}': { hidden: true, reason: 'Abusive language' },
  'POST /contact': { name: 'Riya Shah', email: 'riya@example.com', topic: 'brand', message: 'We want to book five food creators in Pune next month.' },
  'PATCH /admin/contact-messages/{id}': { status: 'resolved', note: 'Replied by email' },
  'POST /orders/{id}/live': { url: 'https://www.instagram.com/reel/XXXXXXXXXXX/' },
  'POST /orders/{id}/request-revision': { feedback: 'Please show the hood in the first three seconds.' },
  'POST /orders/{id}/cancel': { note: 'The creator missed our launch date' },
  'POST /admin/orders/{id}/cancel': { note: 'Creator unreachable for 5 days', refund: 'policy' },
  'PATCH /admin/settings': {
    platformFeeBps: 1500,
    bookingAmountPaise: 50000,
    business: { legalName: 'Influenzaa', address: 'Mumbai, Maharashtra', email: 'billing@example.com', gstin: '' },
  },
  'PUT /payouts/account': { method: 'bank', accountHolderName: 'Priya Sharma', accountNumber: '50100012345678', ifsc: 'HDFC0001234' },
  'POST /admin/payouts': { creatorId: '{{payoutCreatorId}}', orderIds: ['{{orderId}}'], reference: 'UTR123456789012', note: 'Weekly payout' },
};

/** Postman variable used for each path parameter. */
const PATH_VARIABLES: Record<string, Record<string, string>> = {
  '/admin/creators/{id}': { id: 'creatorUserId' },
  '/admin/creators/{id}/verification': { id: 'creatorUserId' },
  '/admin/creators/{id}/status': { id: 'creatorUserId' },
  '/creator-services/{id}': { id: 'serviceId' },
  '/creator-services/{id}/status': { id: 'serviceId' },
  '/admin/catalog/niches/{id}': { id: 'adminNicheId' },
  '/admin/catalog/service-categories/{id}': { id: 'adminCategoryId' },
  '/instagram/data-deletion/{code}': { code: 'deletionCode' },
  '/discovery/creators/{id}': { id: 'listedCreatorId' },
  '/cart/items/{serviceId}': { serviceId: 'listedServiceId' },
  '/checkout/{id}': { id: 'checkoutId' },
  '/checkout/{id}/verify': { id: 'checkoutId' },
  '/checkout/{id}/mock-pay': { id: 'checkoutId' },
  '/orders/{id}': { id: 'orderId' },
  '/orders/{id}/accept': { id: 'orderId' },
  '/orders/{id}/decline': { id: 'orderId' },
  '/orders/{id}/drafts': { id: 'orderId' },
  '/orders/{id}/live': { id: 'orderId' },
  '/orders/{id}/approve': { id: 'orderId' },
  '/orders/{id}/request-revision': { id: 'orderId' },
  '/orders/{id}/cancel': { id: 'orderId' },
  '/orders/{id}/pay': { id: 'orderId' },
  '/admin/orders/{id}': { id: 'orderId' },
  '/admin/orders/{id}/cancel': { id: 'orderId' },
  '/admin/orders/{id}/retry-refund': { id: 'orderId' },
  '/admin/payouts/owed/{creatorId}': { creatorId: 'payoutCreatorId' },
  '/orders/{id}/uploads': { id: 'orderId' },
  '/orders/{id}/drafts/{draftId}/files/{index}': { id: 'orderId', draftId: 'draftId', index: 'fileIndex' },
  '/admin/orders/{id}/drafts/{draftId}/files/{index}': { id: 'orderId', draftId: 'draftId', index: 'fileIndex' },
  '/orders/{id}/dispute': { id: 'orderId' },
  '/orders/{id}/dispute/messages': { id: 'orderId' },
  '/orders/{id}/review': { id: 'orderId' },
  '/discovery/creators/{id}/reviews': { id: 'listedCreatorId' },
  '/discovery/creators/{id}/instagram': { id: 'listedCreatorId' },
  '/notifications/{id}/read': { id: 'notificationId' },
  '/receipts/{paymentId}': { paymentId: 'checkoutId' },
  '/admin/reports/receipts/{paymentId}': { paymentId: 'checkoutId' },
  '/admin/disputes/{id}': { id: 'disputeId' },
  '/admin/disputes/{id}/messages': { id: 'disputeId' },
  '/admin/disputes/{id}/resolve': { id: 'disputeId' },
  '/admin/reviews/{id}': { id: 'reviewId' },
  '/campaigns/mine/{id}': { id: 'campaignId' },
  '/campaigns/mine/{id}/close': { id: 'campaignId' },
  '/campaigns/open/{id}': { id: 'campaignId' },
  '/campaigns/open/{id}/applications': { id: 'campaignId' },
  '/campaigns/applications/{id}': { id: 'applicationId' },
  '/campaigns/applications/{id}/hire': { id: 'applicationId' },
  '/campaigns/my-applications/{id}': { id: 'applicationId' },
  '/campaigns/my-applications/{id}/withdraw': { id: 'applicationId' },
  '/admin/campaigns/{id}': { id: 'campaignId' },
  '/admin/campaigns/{id}/review': { id: 'campaignId' },
  '/admin/campaigns/{id}/close': { id: 'campaignId' },
  '/admin/contact-messages/{id}': { id: 'contactMessageId' },
  '/uploads/local/{key}': { key: 'uploadKey' },
};

/** Test scripts that save values from responses into collection variables. */
const SCRIPTS: Record<string, string[]> = {
  'POST /auth/register': [
    'const body = pm.response.json();',
    "if (body.otp && body.otp.devCode) pm.collectionVariables.set('otpCode', body.otp.devCode);",
  ],
  'POST /auth/login': [
    'const body = pm.response.json();',
    "if (body.otp && body.otp.devCode) pm.collectionVariables.set('otpCode', body.otp.devCode);",
  ],
  'POST /auth/verify-otp': [
    'const body = pm.response.json();',
    "if (body.accessToken) pm.collectionVariables.set('accessToken', body.accessToken);",
    "if (body.user && body.user.role === 'creator') pm.collectionVariables.set('creatorUserId', body.user.id);",
    "if (body.signup) pm.collectionVariables.set('signupToken', body.signup.signupToken);",
  ],
  'POST /auth/complete-signup': [
    'const body = pm.response.json();',
    "if (body.accessToken) pm.collectionVariables.set('accessToken', body.accessToken);",
    "if (body.user && body.user.role === 'creator') pm.collectionVariables.set('creatorUserId', body.user.id);",
  ],
  'POST /auth/refresh': [
    'const body = pm.response.json();',
    "if (body.accessToken) pm.collectionVariables.set('accessToken', body.accessToken);",
  ],
  'POST /admin/auth/login': [
    'const body = pm.response.json();',
    "if (body.accessToken) pm.collectionVariables.set('adminToken', body.accessToken);",
  ],
  'POST /admin/auth/refresh': [
    'const body = pm.response.json();',
    "if (body.accessToken) pm.collectionVariables.set('adminToken', body.accessToken);",
  ],
  'GET /catalog': [
    'const body = pm.response.json();',
    "if (body.niches && body.niches[0]) pm.collectionVariables.set('nicheId', body.niches[0].id);",
    "const reel = (body.serviceCategories || []).find((c) => c.slug === 'reel') || (body.serviceCategories || [])[0];",
    "if (reel) pm.collectionVariables.set('categoryId', reel.id);",
  ],
  'POST /creator-services': [
    'const body = pm.response.json();',
    "if (body.service) pm.collectionVariables.set('serviceId', body.service.id);",
  ],
  'GET /creator-services/mine': [
    'const body = pm.response.json();',
    "if (body.data && body.data[0] && !pm.collectionVariables.get('serviceId')) pm.collectionVariables.set('serviceId', body.data[0].id);",
  ],
  'GET /admin/creators': [
    'const body = pm.response.json();',
    "if (body.data && body.data[0] && !pm.collectionVariables.get('creatorUserId')) pm.collectionVariables.set('creatorUserId', body.data[0].id);",
  ],
  'GET /discovery/creators': [
    'const body = pm.response.json();',
    "if (body.data && body.data[0]) pm.collectionVariables.set('listedCreatorId', body.data[0].id);",
  ],
  'GET /discovery/creators/{id}': [
    'const body = pm.response.json();',
    "if (body.services && body.services[0]) pm.collectionVariables.set('listedServiceId', body.services[0].id);",
  ],
  'POST /checkout': [
    'const body = pm.response.json();',
    "if (body.payment) pm.collectionVariables.set('checkoutId', body.payment.id);",
    "if (body.gateway) pm.collectionVariables.set('razorpayOrderId', body.gateway.orderId);",
  ],
  // Balance payments are confirmed with the same verify and mock-pay requests as bookings
  'POST /orders/{id}/pay': [
    'const body = pm.response.json();',
    "if (body.payment) pm.collectionVariables.set('checkoutId', body.payment.id);",
    "if (body.gateway) pm.collectionVariables.set('razorpayOrderId', body.gateway.orderId);",
  ],
  'POST /orders/{id}/uploads': [
    'const body = pm.response.json();',
    "if (body.upload) pm.collectionVariables.set('uploadId', body.upload.id);",
    '// PUT the file to body.target.url (Postman: Body > binary) with the Content-Type in body.target.headers',
  ],
  'GET /orders/{id}': [
    'const body = pm.response.json();',
    'const draft = body.order && body.order.drafts && body.order.drafts[body.order.drafts.length - 1];',
    "if (draft) { pm.collectionVariables.set('draftId', draft.id); pm.collectionVariables.set('fileIndex', '0'); }",
  ],
  'GET /notifications': [
    'const body = pm.response.json();',
    "if (body.data && body.data[0]) pm.collectionVariables.set('notificationId', body.data[0].id);",
  ],
  'GET /admin/disputes': [
    'const body = pm.response.json();',
    "if (body.data && body.data[0]) pm.collectionVariables.set('disputeId', body.data[0].id);",
  ],
  'GET /admin/reviews': [
    'const body = pm.response.json();',
    "if (body.data && body.data[0]) pm.collectionVariables.set('reviewId', body.data[0].id);",
  ],
  'GET /admin/contact-messages': [
    'const body = pm.response.json();',
    "if (body.data && body.data[0]) pm.collectionVariables.set('contactMessageId', body.data[0].id);",
  ],
  'POST /campaigns': [
    'const body = pm.response.json();',
    "if (body.campaign) pm.collectionVariables.set('campaignId', body.campaign.id);",
  ],
  'GET /campaigns/open': [
    'const body = pm.response.json();',
    "if (body.data && body.data[0]) pm.collectionVariables.set('campaignId', body.data[0].id);",
  ],
  'POST /campaigns/open/{id}/applications': [
    'const body = pm.response.json();',
    "if (body.application) pm.collectionVariables.set('applicationId', body.application.id);",
  ],
  'GET /campaigns/mine/{id}': [
    'const body = pm.response.json();',
    "if (body.applications && body.applications[0]) pm.collectionVariables.set('applicationId', body.applications[0].id);",
  ],
  'POST /campaigns/applications/{id}/hire': [
    'const body = pm.response.json();',
    "if (body.payment) pm.collectionVariables.set('checkoutId', body.payment.id);",
    "if (body.gateway) pm.collectionVariables.set('razorpayOrderId', body.gateway.orderId);",
  ],
  'GET /admin/payouts/owed': [
    'const body = pm.response.json();',
    "if (body.data && body.data[0]) pm.collectionVariables.set('payoutCreatorId', body.data[0].creator.id);",
  ],
  'POST /checkout/{id}/mock-pay': [
    'const body = pm.response.json();',
    "if (body.orders && body.orders[0]) pm.collectionVariables.set('orderId', body.orders[0].id);",
  ],
  'POST /checkout/{id}/verify': [
    'const body = pm.response.json();',
    "if (body.orders && body.orders[0]) pm.collectionVariables.set('orderId', body.orders[0].id);",
  ],
  'GET /orders': [
    'const body = pm.response.json();',
    "if (body.data && body.data[0] && !pm.collectionVariables.get('orderId')) pm.collectionVariables.set('orderId', body.data[0].id);",
  ],
  'GET /admin/orders': [
    'const body = pm.response.json();',
    "if (body.data && body.data[0] && !pm.collectionVariables.get('orderId')) pm.collectionVariables.set('orderId', body.data[0].id);",
  ],
  'GET /admin/catalog': [
    'const body = pm.response.json();',
    "if (body.niches && body.niches[0] && !pm.collectionVariables.get('adminNicheId')) pm.collectionVariables.set('adminNicheId', body.niches[0].id);",
    "if (body.serviceCategories && body.serviceCategories[0] && !pm.collectionVariables.get('adminCategoryId')) pm.collectionVariables.set('adminCategoryId', body.serviceCategories[0].id);",
  ],
  'POST /admin/catalog/niches': [
    'const body = pm.response.json();',
    "if (body.niche) pm.collectionVariables.set('adminNicheId', body.niche.id);",
  ],
  'POST /admin/catalog/service-categories': [
    'const body = pm.response.json();',
    "if (body.serviceCategory) pm.collectionVariables.set('adminCategoryId', body.serviceCategory.id);",
  ],
};

/** Values the scripts fill in; listed so they show up in Postman's Variables tab. */
const RUNTIME_VARIABLES = [
  'accessToken', 'adminToken', 'otpCode', 'signupToken', 'creatorUserId', 'nicheId', 'categoryId', 'serviceId',
  'adminNicheId', 'adminCategoryId', 'deletionCode', 'listedCreatorId', 'listedServiceId', 'checkoutId',
  'razorpayOrderId', 'orderId', 'payoutCreatorId', 'uploadId', 'draftId', 'fileIndex', 'notificationId', 'disputeId',
  'reviewId', 'uploadKey', 'campaignId', 'applicationId', 'contactMessageId',
];

// ---------------------------------------------------------------------------
// OpenAPI helpers
// ---------------------------------------------------------------------------

export interface Operation {
  method: Method;
  path: string;
  key: string;
  tag: string;
  op: Json;
}

export function loadSpec(file = SPEC_PATH): Json {
  return YAML.parse(fs.readFileSync(file, 'utf8')) as Json;
}

export function listOperations(spec: Json): Operation[] {
  const paths = spec.paths as Record<string, Record<string, Json>>;
  const result: Operation[] = [];
  for (const [p, item] of Object.entries(paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const tag = ((op.tags as string[] | undefined) ?? ['Other'])[0];
      result.push({ method, path: p, key: `${method.toUpperCase()} ${p}`, tag, op });
    }
  }
  return result;
}

function resolve(spec: Json, node: unknown): Json {
  let current = node as Json;
  const seen = new Set<string>();
  while (current && typeof current.$ref === 'string') {
    const ref = current.$ref;
    if (seen.has(ref)) break;
    seen.add(ref);
    current = ref
      .replace(/^#\//, '')
      .split('/')
      .reduce<unknown>((acc, part) => (acc as Json)?.[part], spec) as Json;
  }
  return current ?? {};
}

type Access =
  | 'Public'
  | 'Signed-in creator or buyer'
  | 'Creator'
  | 'Buyer'
  | 'Admin'
  | 'Meta (signed request)'
  | 'Razorpay (signed webhook)';

/**
 * Who may call an endpoint, from its path and security (roles are enforced in
 * code). An operation can state it with `x-access`.
 */
function accessFor(o: Operation): Access {
  if (typeof o.op['x-access'] === 'string') return o.op['x-access'] as Access;
  if (o.path.startsWith('/instagram/meta/')) return 'Meta (signed request)';
  if (!o.op.security) return 'Public';
  if (o.path.startsWith('/admin/')) return 'Admin';
  if (o.path === '/auth/me') return 'Signed-in creator or buyer';
  return 'Creator';
}

function jsonBody(spec: Json, o: Operation): { schema: Json; example?: unknown } | null {
  const content = (o.op.requestBody as Json | undefined)?.content as Record<string, Json> | undefined;
  const json = content?.['application/json'];
  if (!json) return null;
  return { schema: resolve(spec, json.schema), example: json.example };
}

function formBody(o: Operation): Json | null {
  const content = (o.op.requestBody as Json | undefined)?.content as Record<string, Json> | undefined;
  const form = content?.['application/x-www-form-urlencoded'];
  return form ? ((form.schema as Json) ?? {}) : null;
}

/** Builds an example value from a schema, for bodies without a hand-written example. */
function exampleFor(spec: Json, raw: unknown): unknown {
  const schema = resolve(spec, raw);
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  switch (schema.type) {
    case 'object': {
      const props = (schema.properties as Record<string, unknown>) ?? {};
      return Object.fromEntries(Object.entries(props).map(([k, v]) => [k, exampleFor(spec, v)]));
    }
    case 'array':
      return [exampleFor(spec, schema.items)];
    case 'integer':
    case 'number':
      return (schema.minimum as number | undefined) ?? 1;
    case 'boolean':
      return true;
    default:
      return schema.format === 'email' ? 'user@example.com' : 'string';
  }
}

function parameters(spec: Json, o: Operation): Json[] {
  return ((o.op.parameters as unknown[]) ?? []).map((p) => resolve(spec, p));
}

function typeLabel(spec: Json, raw: unknown): string {
  const s = resolve(spec, raw);
  if (Array.isArray(s.enum)) return s.enum.map((v) => `\`${String(v)}\``).join(' \\| ');
  if (s.type === 'array') return `${typeLabel(spec, s.items)}[]`;
  return String(s.type ?? (s.$ref ? 'object' : 'any'));
}

function constraints(s: Json): string {
  const parts: string[] = [];
  if (s.minLength !== undefined) parts.push(`min length ${s.minLength}`);
  if (s.maxLength !== undefined) parts.push(`max length ${s.maxLength}`);
  if (s.minimum !== undefined) parts.push(`min ${s.minimum}`);
  if (s.maximum !== undefined) parts.push(`max ${s.maximum}`);
  if (s.maxItems !== undefined) parts.push(`max ${s.maxItems} items`);
  if (s.pattern !== undefined) parts.push(`pattern \`${s.pattern}\``);
  if (s.format !== undefined) parts.push(String(s.format));
  if (s.default !== undefined) parts.push(`default \`${JSON.stringify(s.default)}\``);
  return parts.join(', ');
}

const cell = (text: unknown) => String(text ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim();

// ---------------------------------------------------------------------------
// Markdown reference
// ---------------------------------------------------------------------------

export function buildMarkdown(spec: Json): string {
  const info = spec.info as Json;
  const tags = (spec.tags as Array<{ name: string; description?: string }>) ?? [];
  const ops = listOperations(spec);
  const base = ((spec.servers as Json[] | undefined)?.[0]?.url as string) ?? '';
  const anchor = (text: string) => text.toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-');

  const out: string[] = [];
  out.push(`# ${info.title} reference (v${info.version})`);
  out.push('');
  out.push('> Generated from `api/src/openapi.yaml` by `npm run docs:api`. Do not edit by hand.');
  out.push('');
  out.push(`Base URL (local): \`${base}\`.`);
  out.push('');
  out.push(String(info.description ?? '').trim());
  out.push('');
  out.push('## Postman');
  out.push('');
  out.push('Import `postman/Influenzaa.postman_collection.json` and `postman/Influenzaa.local.postman_environment.json`, then select the **Influenzaa local** environment and set `adminPassword`.');
  out.push('');
  out.push('- **Website user:** run *Auth → POST /auth/register* (or *POST /auth/login*), then *POST /auth/verify-otp*. Locally `OTP_DEV_ECHO=true` returns the code, which the collection stores as `otpCode`. The access token is saved as `accessToken`. For a new phone or email, *POST /auth/login* then *POST /auth/verify-otp* (purpose `login`) returns a sign-up pass, saved as `signupToken`; finish with *POST /auth/complete-signup*.');
  out.push('- **Admin:** run *Admin auth → POST /admin/auth/login*. The token is saved as `adminToken` and used by every `/admin` request.');
  out.push('- Requests that create or list things save ids (`nicheId`, `categoryId`, `serviceId`, `creatorUserId`, ...) for the requests that follow. Run *Catalog → GET /catalog* before updating a profile or adding a service, and *Admin creators → GET /admin/creators* or *Admin catalog → GET /admin/catalog* before the admin requests that need an id.');
  out.push('- **Discovery** needs no sign-in. *Discovery → GET /discovery/creators* saves the first result as `listedCreatorId` for *GET /discovery/creators/{id}*. A creator appears only once approved; see `docs/discovery.md`.');
  out.push('- **Booking (local):** sign in as a buyer, run *GET /discovery/creators/{id}* (saves `listedServiceId`), *POST /cart/items*, *POST /checkout* (saves `checkoutId`), then *POST /checkout/{id}/mock-pay* with the mock gateway (saves `orderId`). Sign in as the creator to accept, then as the buyer run *POST /orders/{id}/pay* and *POST /checkout/{id}/mock-pay* again to pay the balance; `accessToken` holds whoever signed in last. See `docs/orders-payments.md`.');
  out.push('- Postman keeps the refresh cookies, so the refresh and logout requests work after signing in.');
  out.push('');
  out.push('## Endpoints');
  out.push('');
  out.push('| Method | Path | Access | Summary |');
  out.push('| --- | --- | --- | --- |');
  for (const o of ops) {
    out.push(`| ${o.method.toUpperCase()} | [\`${o.path}\`](#${anchor(`${o.method} ${o.path}`)}) | ${accessFor(o)} | ${cell(o.op.summary)} |`);
  }

  for (const tag of [...tags.map((t) => t.name), ...new Set(ops.map((o) => o.tag))].filter((t, i, a) => a.indexOf(t) === i)) {
    const tagOps = ops.filter((o) => o.tag === tag);
    if (tagOps.length === 0) continue;
    out.push('');
    out.push(`## ${tag}`);
    const description = tags.find((t) => t.name === tag)?.description;
    if (description) {
      out.push('');
      out.push(description);
    }
    for (const o of tagOps) {
      out.push('');
      out.push(`### ${o.method.toUpperCase()} ${o.path}`);
      out.push('');
      out.push(`**${cell(o.op.summary)}** · Access: ${accessFor(o)}`);
      if (o.op.description) {
        out.push('');
        out.push(String(o.op.description).trim());
      }

      const params = parameters(spec, o);
      if (params.length) {
        out.push('');
        out.push('| Parameter | In | Type | Required | Notes |');
        out.push('| --- | --- | --- | --- | --- |');
        for (const p of params) {
          const schema = resolve(spec, p.schema);
          const notes = [p.description, constraints(schema)].filter(Boolean).join('; ');
          out.push(`| \`${p.name}\` | ${p.in} | ${typeLabel(spec, schema)} | ${p.required ? 'yes' : 'no'} | ${cell(notes)} |`);
        }
      }

      const body = jsonBody(spec, o);
      if (body) {
        const props = (body.schema.properties as Record<string, unknown>) ?? {};
        const required = new Set((body.schema.required as string[]) ?? []);
        out.push('');
        out.push('Request body (JSON):');
        if (body.schema.description) out.push(`${cell(body.schema.description)}`);
        if (Object.keys(props).length) {
          out.push('');
          out.push('| Field | Type | Required | Notes |');
          out.push('| --- | --- | --- | --- |');
          for (const [name, raw] of Object.entries(props)) {
            const s = resolve(spec, raw);
            const notes = [s.description, constraints(s)].filter(Boolean).join('; ');
            out.push(`| \`${name}\` | ${typeLabel(spec, s)} | ${required.has(name) ? 'yes' : 'no'} | ${cell(notes)} |`);
          }
        }
        out.push('');
        out.push('```json');
        out.push(JSON.stringify(stripVariables(BODIES[o.key] ?? body.example ?? exampleFor(spec, body.schema)), null, 2));
        out.push('```');
      }
      const form = formBody(o);
      if (form) {
        out.push('');
        out.push(`Request body (form): ${Object.keys((form.properties as Json) ?? {}).map((k) => `\`${k}\``).join(', ')}`);
      }

      const responses = (o.op.responses as Record<string, unknown>) ?? {};
      out.push('');
      out.push('| Status | Meaning |');
      out.push('| --- | --- |');
      for (const [status, raw] of Object.entries(responses)) {
        out.push(`| ${status} | ${cell(resolve(spec, raw).description)} |`);
      }
    }
  }
  out.push('');
  return out.join('\n');
}

/** Postman variables read badly in docs; show placeholders instead. */
function stripVariables(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value ?? null).replace(/\{\{(\w+)\}\}/g, (_m, name: string) =>
      name.endsWith('Email') ? 'creator@example.com' : name.endsWith('Id') ? '<id>' : `<${name}>`,
    ),
  );
}

// ---------------------------------------------------------------------------
// Postman collection (v2.1)
// ---------------------------------------------------------------------------

export function buildCollection(spec: Json): Json {
  const info = spec.info as Json;
  const tags = (spec.tags as Array<{ name: string; description?: string }>) ?? [];
  const ops = listOperations(spec);
  const tagNames = [...tags.map((t) => t.name), ...ops.map((o) => o.tag)].filter((t, i, a) => a.indexOf(t) === i);

  const folders = tagNames
    .map((tag) => {
      const items = ops.filter((o) => o.tag === tag).map((o) => requestItem(spec, o));
      if (items.length === 0) return null;
      const description = tags.find((t) => t.name === tag)?.description;
      return { name: tag, ...(description ? { description } : {}), item: items };
    })
    .filter(Boolean);

  return {
    info: {
      name: String(info.title),
      description: `${String(info.description ?? '').trim()}\n\nGenerated from api/src/openapi.yaml (v${info.version}) by \`npm run docs:api\`. Do not edit by hand; regenerate instead.`,
      version: String(info.version),
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] },
    variable: [
      { key: 'baseUrl', value: 'http://localhost:4000/api/v1' },
      ...RUNTIME_VARIABLES.map((key) => ({ key, value: '' })),
    ],
    item: folders,
  };
}

function requestItem(spec: Json, o: Operation): Json {
  const segments = o.path.split('/').filter(Boolean);
  const vars = PATH_VARIABLES[o.path] ?? {};
  const pathParams = parameters(spec, o).filter((p) => p.in === 'path');
  const queryParams = parameters(spec, o).filter((p) => p.in === 'query');

  const url: Json = {
    raw: `{{baseUrl}}${o.path.replace(/\{(\w+)\}/g, ':$1')}`,
    host: ['{{baseUrl}}'],
    path: segments.map((s) => s.replace(/^\{(\w+)\}$/, ':$1')),
  };
  if (queryParams.length) {
    url.query = queryParams.map((p) => {
      const schema = resolve(spec, p.schema);
      const value = schema.default ?? (Array.isArray(schema.enum) ? schema.enum[0] : '');
      return { key: String(p.name), value: String(value), disabled: true, description: cell(p.description ?? typeLabel(spec, schema)) };
    });
  }
  if (pathParams.length) {
    url.variable = pathParams.map((p) => ({
      key: String(p.name),
      value: vars[String(p.name)] ? `{{${vars[String(p.name)]}}}` : '',
      description: cell(p.description ?? ''),
    }));
  }

  const request: Json = { method: o.method.toUpperCase(), header: [], url };
  const descriptionParts = [o.op.description ? String(o.op.description).trim() : '', `Access: ${accessFor(o)}`];
  request.description = descriptionParts.filter(Boolean).join('\n\n');

  const access = accessFor(o);
  if (access === 'Public' || access === 'Meta (signed request)' || access === 'Razorpay (signed webhook)') request.auth = { type: 'noauth' };
  else if (access === 'Admin') request.auth = { type: 'bearer', bearer: [{ key: 'token', value: '{{adminToken}}', type: 'string' }] };
  // Creator / signed-in user: inherit the collection's {{accessToken}}

  const body = jsonBody(spec, o);
  if (body) {
    request.header = [{ key: 'Content-Type', value: 'application/json' }];
    request.body = {
      mode: 'raw',
      raw: JSON.stringify(BODIES[o.key] ?? body.example ?? exampleFor(spec, body.schema), null, 2),
      options: { raw: { language: 'json' } },
    };
  }
  const form = formBody(o);
  if (form) {
    request.body = {
      mode: 'urlencoded',
      urlencoded: Object.keys((form.properties as Json) ?? {}).map((key) => ({ key, value: '', type: 'text' })),
    };
  }

  const item: Json = { name: `${o.method.toUpperCase()} ${o.path} · ${cell(o.op.summary)}`, request };
  const script = SCRIPTS[o.key];
  if (script) item.event = [{ listen: 'test', script: { type: 'text/javascript', exec: script } }];
  return item;
}

export function buildEnvironment(spec: Json): Json {
  const base = ((spec.servers as Json[] | undefined)?.[0]?.url as string) ?? 'http://localhost:4000/api/v1';
  return {
    name: 'Influenzaa local',
    values: [
      { key: 'baseUrl', value: base, type: 'default', enabled: true },
      { key: 'creatorEmail', value: 'creator.test@example.com', type: 'default', enabled: true },
      { key: 'adminEmail', value: 'admin@influenzaa.local', type: 'default', enabled: true },
      // Never commit a real password; each developer fills this in locally
      { key: 'adminPassword', value: '', type: 'secret', enabled: true },
    ],
    _postman_variable_scope: 'environment',
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export function generatedFiles(spec = loadSpec()): Record<string, string> {
  return {
    [OUTPUTS.markdown]: buildMarkdown(spec),
    [OUTPUTS.collection]: `${JSON.stringify(buildCollection(spec), null, 2)}\n`,
    [OUTPUTS.environment]: `${JSON.stringify(buildEnvironment(spec), null, 2)}\n`,
  };
}

const normalize = (text: string) => text.replace(/\r\n/g, '\n');

/** Files whose content on disk differs from what the spec generates. */
export function staleFiles(): string[] {
  return Object.entries(generatedFiles())
    .filter(([file, content]) => !fs.existsSync(file) || normalize(fs.readFileSync(file, 'utf8')) !== content)
    .map(([file]) => path.relative(API_ROOT, file));
}

if (require.main === module) {
  if (process.argv.includes('--check')) {
    const stale = staleFiles();
    if (stale.length) {
      console.error(`Out of date: ${stale.join(', ')}. Run "npm run docs:api" in api/.`);
      process.exit(1);
    }
    console.log('API docs and Postman collection are up to date.');
  } else {
    for (const [file, content] of Object.entries(generatedFiles())) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
      console.log(`wrote ${path.relative(API_ROOT, file)}`);
    }
  }
}
