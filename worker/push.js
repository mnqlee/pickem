/* ONE PUSH NOTIFICATION TO ONE PHONE (v1.49.1).

   The league desk (league.js) sends its first push with this: "You now
   run Sunday Crew." The message is built exactly as worker/live.js builds
   its reminders, so a phone treats both the same. live.js still carries
   its own copy for now; when live.js is next changed it should import
   this one, and its send tests should move here with it.

   `accessToken` is a Google token that carries the firebase.messaging
   scope. Returns 'ok', 'dead' (FCM says this phone's registration is
   gone) or 'fail' (anything else). It never throws: a notification that
   cannot be sent must never undo or fail the thing it reports. */
export async function sendPush(env, accessToken, tk, title, body, urgent = false, opts = {}) {
  const origin = String(env.APP_ORIGIN || '').replace(/\/+$/, '');
  if (!origin || !env.GCP_PROJECT || !accessToken || !tk) return 'fail';
  let r;
  try {
    r = await fetch(`https://fcm.googleapis.com/v1/projects/${env.GCP_PROJECT}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: {
        token: tk,
        notification: { title, body },
        webpush: {
          fcm_options: { link: origin + '/index.html' },   // must be absolute
          headers: { Urgency: urgent ? 'high' : 'normal', TTL: String(opts.ttl ?? 3600) },
          notification: {
            renotify: !!urgent,
            tag: opts.tag || `${title}|${Date.now()}`,
            requireInteraction: !!urgent,
            icon: origin + '/icons/icon-192.png',
            badge: origin + '/icons/icon-192.png',
          },
        },
      } }),
    });
  } catch (e) {
    console.log('push: network failure', String(e));
    return 'fail';
  }
  if (r.ok) return 'ok';
  const txt = await r.text().catch(() => '');
  console.log('push failed', r.status, txt.slice(0, 300));
  if (r.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/i.test(txt)) return 'dead';
  return 'fail';
}
