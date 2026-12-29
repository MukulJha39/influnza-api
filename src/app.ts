import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import morgan from 'morgan';
import env from './config/env';
import homeRoutes from './modules/home/home.routes';
import healthRoutes from './modules/health/health.routes';
import authRoutes from './modules/auth/auth.routes';
import adminAuthRoutes from './modules/admin/adminAuth.routes';
import adminUsersRoutes from './modules/admin/adminUsers.routes';
import adminCreatorsRoutes from './modules/admin/adminCreators.routes';
import instagramRoutes from './modules/instagram/instagram.routes';
import creatorsRoutes from './modules/creators/creators.routes';
import creatorServicesRoutes from './modules/services/creatorServices.routes';
import discoveryRoutes from './modules/discovery/discovery.routes';
import {
  adminOrdersRouter,
  adminSettingsRouter,
  cartRouter,
  checkoutRouter,
  ordersRouter,
  paymentWebhookRouter,
} from './modules/orders/orders.routes';
import { adminPayoutsRouter, payoutsRouter } from './modules/payouts/payouts.routes';
import { adminCatalogRouter, publicCatalogRouter } from './modules/catalog/catalog.routes';
import notificationsRoutes from './modules/notifications/notifications.routes';
import localUploadsRoutes from './modules/uploads/localUploads.routes';
import { adminDisputesRouter, orderDisputeRouter } from './modules/disputes/disputes.routes';
import { adminReviewsRouter, orderReviewRouter } from './modules/reviews/reviews.routes';
import { adminReportsRouter, receiptsRouter } from './modules/reports/reports.routes';
import { adminCampaignsRouter, campaignsRouter } from './modules/campaigns/campaigns.routes';
import brandsRoutes from './modules/brands/brands.routes';
import feedRoutes from './modules/feed/feed.routes';
import { adminCommentsRouter, engagementRouter, followsRouter } from './modules/social/social.routes';
import imageUploadsRoutes from './modules/uploads/imageUploads.routes';
import { adminContactRouter, contactRouter } from './modules/contact/contact.routes';
import { notFound, errorHandler } from './middlewares/errorHandler';

const app = express();

app.disable('x-powered-by');
if (env.trustProxy > 0) app.set('trust proxy', env.trustProxy);

app.use(helmet());
app.use(cors({
  origin: [env.websiteUrl, env.adminUrl],
  credentials: true,
}));
app.use(
  express.json({
    limit: '1mb',
    // Razorpay webhook signatures are computed over the exact bytes received
    verify: (req, _res, buf) => {
      if ((req as express.Request).originalUrl?.startsWith('/api/v1/payments/')) (req as express.Request).rawBody = buf;
    },
  }),
);
app.use(cookieParser());
if (env.nodeEnv !== 'test') {
  app.use(morgan(env.nodeEnv === 'production' ? 'combined' : 'dev'));
}

app.use('/', homeRoutes);
app.use('/api/v1/health', healthRoutes);
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/admin/auth', adminAuthRoutes);
app.use('/api/v1/admin/users', adminUsersRoutes);
app.use('/api/v1/admin/creators', adminCreatorsRoutes);
app.use('/api/v1/admin/catalog', adminCatalogRouter);
app.use('/api/v1/catalog', publicCatalogRouter);
app.use('/api/v1/instagram', instagramRoutes);
app.use('/api/v1/creators', creatorsRoutes);
app.use('/api/v1/creator-services', creatorServicesRoutes);
app.use('/api/v1/discovery', discoveryRoutes);
app.use('/api/v1/cart', cartRouter);
app.use('/api/v1/checkout', checkoutRouter);
app.use('/api/v1/orders', ordersRouter);
app.use('/api/v1/orders', orderDisputeRouter);
app.use('/api/v1/orders', orderReviewRouter);
app.use('/api/v1/payments', paymentWebhookRouter);
app.use('/api/v1/admin/orders', adminOrdersRouter);
app.use('/api/v1/admin/settings', adminSettingsRouter);
app.use('/api/v1/payouts', payoutsRouter);
app.use('/api/v1/admin/payouts', adminPayoutsRouter);
app.use('/api/v1/notifications', notificationsRoutes);
app.use('/api/v1/uploads', localUploadsRoutes);
app.use('/api/v1/uploads', imageUploadsRoutes);
app.use('/api/v1/admin/disputes', adminDisputesRouter);
app.use('/api/v1/admin/reviews', adminReviewsRouter);
app.use('/api/v1/admin/reports', adminReportsRouter);
app.use('/api/v1/receipts', receiptsRouter);
app.use('/api/v1/campaigns', campaignsRouter);
app.use('/api/v1/admin/campaigns', adminCampaignsRouter);
app.use('/api/v1/brands', brandsRoutes);
app.use('/api/v1/feed', feedRoutes);
app.use('/api/v1/follows', followsRouter);
app.use('/api/v1/engagement', engagementRouter);
app.use('/api/v1/admin/comments', adminCommentsRouter);
app.use('/api/v1/contact', contactRouter);
app.use('/api/v1/admin/contact-messages', adminContactRouter);
app.use('/api/v1', notFound);
app.use(notFound);
app.use(errorHandler);

export default app;
