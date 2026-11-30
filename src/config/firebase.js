const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');
const config = require('./env');

function usable(value) {
  const text = String(value || '').trim();
  return Boolean(text) && !text.includes('CHANGE_ME');
}

let app = null;
function getFirebase() {
  if (app) return app;
  let credential;
  if (usable(config.firebase.serviceAccountPath) && fs.existsSync(config.firebase.serviceAccountPath)) {
    credential = admin.credential.cert(require(path.resolve(config.firebase.serviceAccountPath)));
  } else if (usable(config.firebase.projectId) && usable(config.firebase.clientEmail) && usable(config.firebase.privateKey)) {
    credential = admin.credential.cert({
      projectId: config.firebase.projectId,
      clientEmail: config.firebase.clientEmail,
      privateKey: config.firebase.privateKey
    });
  } else {
    console.warn('[FCM] Firebase Admin is not configured; push stays off.');
    return null;
  }
  app = admin.initializeApp({ credential });
  return app;
}

/**
 * Multicast FCM with high priority so live-tracking alerts can wake devices.
 */
async function sendPush(tokens, notification, data = {}) {
  const firebase = getFirebase();
  if (!firebase) {
    console.warn('[FCM] Firebase Admin is not configured; push was not sent.');
    return { successCount: 0, failureCount: tokens?.length || 0, skipped: true };
  }
  if (!tokens?.length) return { successCount: 0, failureCount: 0 };
  const unique = [...new Set(tokens.filter(Boolean))];
  if (!unique.length) return { successCount: 0, failureCount: 0 };

  const stringData = Object.fromEntries(
    Object.entries(data || {}).map(([k, v]) => [k, v == null ? '' : String(v)])
  );

  const result = await admin.messaging().sendEachForMulticast({
    tokens: unique,
    notification: notification
      ? { title: notification.title || '', body: notification.body || '' }
      : undefined,
    data: stringData,
    android: {
      priority: 'high',
      notification: {
        channelId: 'zenjigo_rides',
        sound: 'default',
        defaultVibrateTimings: true,
        priority: 'high'
      }
    },
    apns: {
      headers: { 'apns-priority': '10' },
      payload: {
        aps: {
          sound: 'default',
          contentAvailable: true,
          mutableContent: true
        }
      }
    }
  });
  const failures = [];
  result.responses.forEach((response, index) => {
    if (!response.success) {
      failures.push({
        token: unique[index],
        code: response.error?.code || 'messaging/unknown-error'
      });
    }
  });
  if (failures.length) {
    console.warn(`[FCM] Delivery failures: ${failures.length}/${unique.length}; codes: ${
      [...new Set(failures.map((failure) => failure.code))].join(', ')
    }`);
  }
  return {
    successCount: result.successCount,
    failureCount: result.failureCount,
    failures
  };
}

module.exports = { admin, getFirebase, sendPush };
