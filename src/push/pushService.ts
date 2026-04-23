/**
 * Push notification service using Firebase Admin SDK.
 * Set FIREBASE_SERVICE_ACCOUNT env var (JSON string of service account).
 */
import admin from 'firebase-admin';

let app: admin.app.App | null = null;

export function initPush() {
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!sa) {
    console.warn('[Push] FIREBASE_SERVICE_ACCOUNT not set — push notifications disabled');
    return;
  }
  try {
    const credential = JSON.parse(sa);
    app = admin.initializeApp({ credential: admin.credential.cert(credential) });
    console.log('[Push] Firebase Admin initialized');
  } catch (e) {
    console.error('[Push] Failed to init Firebase Admin:', e);
  }
}

export async function sendPush(
  fcmToken: string,
  title: string,
  body: string,
  data?: Record<string, string>,
) {
  if (!app) return;
  try {
    await admin.messaging(app).send({
      token: fcmToken,
      notification: { title, body },
      data,
      android: { priority: 'high', notification: { sound: 'default' } },
      apns: { payload: { aps: { sound: 'default', badge: 1 } } },
    });
  } catch (err: any) {
    console.error('[Push] sendPush error:', err.message);
  }
}

export async function sendBulkPush(
  fcmTokens: string[],
  title: string,
  body: string,
  data?: Record<string, string>,
) {
  if (!app || fcmTokens.length === 0) return;
  const chunks: string[][] = [];
  for (let i = 0; i < fcmTokens.length; i += 500) chunks.push(fcmTokens.slice(i, i + 500));
  for (const chunk of chunks) {
    try {
      await admin.messaging(app).sendEachForMulticast({ tokens: chunk, notification: { title, body }, data });
    } catch (e: any) {
      console.error('[Push] sendBulkPush chunk error:', e.message);
    }
  }
}
