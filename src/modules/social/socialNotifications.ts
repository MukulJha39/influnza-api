import { NotificationModel } from '../notifications/notification.model';
import { notify } from '../notifications/notifications.service';
import { UserModel } from '../users/user.model';

/** The same person repeating the same action (unfollow, follow again) notifies once in this time. */
const QUIET_MS = 24 * 60 * 60 * 1000;

/** In-app only: follows, likes and comments never send email or SMS. */
export async function notifySocial(
  actorId: string,
  userId: string,
  type: 'social.followed' | 'social.liked' | 'social.commented',
  message: (actorName: string) => { title: string; body: string; link: string },
): Promise<void> {
  if (actorId === userId) return;
  try {
    const actor = await UserModel.findById(actorId).select('name').lean();
    if (!actor) return;
    const content = message(actor.name);
    // Every comment is news; repeated follows and likes are not
    if (
      type !== 'social.commented' &&
      (await NotificationModel.exists({ userId, type, title: content.title.slice(0, 200), createdAt: { $gt: new Date(Date.now() - QUIET_MS) } }))
    ) {
      return;
    }
    await notify({ userId, type, ...content });
  } catch (error) {
    console.warn(`[social] could not notify (${type}): ${(error as Error).message}`);
  }
}
