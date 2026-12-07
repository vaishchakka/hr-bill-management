const encoder = new TextEncoder();

export function slackRosterHandler(config, fetcher = fetch, runInBackground) {
  async function slack(method, params) {
    const url = new URL(`https://slack.com/api/${method}`);
    url.search = new URLSearchParams(params).toString();
    const response = await fetcher(url, {
      headers: { Authorization: `Bearer ${config.botToken}` },
      signal: AbortSignal.timeout(4500),
    });
    const result = await response.json();
    if (!response.ok || result.ok !== true) throw new Error(`Slack ${method} failed`);
    return result;
  }

  async function lookupUser(userId) {
    const { user } = await slack('users.info', { user: userId });
    if (user?.id !== userId) throw new Error('Slack returned an unexpected user');
    return user;
  }

  function rosterEmail(user) {
    const email = user.profile?.email?.trim().toLowerCase() ?? '';
    if (user.is_bot || user.is_app_user || user.deleted || user.is_email_confirmed !== true ||
        !/^[^\s@]+@gatech\.edu$/.test(email)) return null;
    return email;
  }

  async function writeMembership(userId, changeTime, email) {
    const saved = await fetcher(`${config.supabaseUrl}/rest/v1/rpc/sync_slack_roster_member`, {
      method: 'POST',
      headers: { apikey: config.serviceKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slack_user: userId, change_time: changeTime, member_email: email }),
      signal: AbortSignal.timeout(4500),
    });
    if (!saved.ok) throw new Error('Supabase roster write failed');
  }

  async function preload(botId, changeTime) {
    const memberIds = new Set();
    let cursor = '';
    do {
      const page = await slack('conversations.members', {
        channel: config.channel, limit: '200', cursor,
      });
      for (const userId of page.members) memberIds.add(userId);
      cursor = page.response_metadata?.next_cursor ?? '';
    } while (cursor);
    memberIds.delete(botId);

    // Bound profile lookups and writes so larger channels do not trigger a burst.
    const ids = [...memberIds];
    let failed = 0;
    for (let offset = 0; offset < ids.length; offset += 5) {
      const batch = await Promise.allSettled(ids.slice(offset, offset + 5).map(async (userId) => {
        const email = rosterEmail(await lookupUser(userId));
        if (email) await writeMembership(userId, changeTime, email);
      }));
      failed += batch.filter(({ status }) => status === 'rejected').length;
    }
    if (failed) throw new Error(`${failed} preload entries failed`);
    console.info('Slack roster preload complete');
  }

  return async (request) => {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    if (!config.signingSecret || !config.channel || !config.team || !config.botToken ||
        !config.supabaseUrl || !config.serviceKey) {
      return new Response(null, { status: 503 });
    }

    const timestamp = request.headers.get('x-slack-request-timestamp') ?? '';
    const signature = request.headers.get('x-slack-signature') ?? '';
    if (!/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
        !/^v0=[a-f0-9]{64}$/.test(signature)) {
      return new Response(null, { status: 401 });
    }

    const body = await request.text();
    const key = await crypto.subtle.importKey(
      'raw', encoder.encode(config.signingSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'],
    );
    const digest = Uint8Array.from(signature.slice(3).match(/../g), (pair) => Number.parseInt(pair, 16));
    if (!await crypto.subtle.verify('HMAC', key, digest, encoder.encode(`v0:${timestamp}:${body}`))) {
      return new Response(null, { status: 401 });
    }

    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (payload?.type === 'url_verification' && typeof payload.challenge === 'string') {
      return Response.json({ challenge: payload.challenge });
    }

    const event = payload?.event;
    const leaving = event?.type === 'member_left_channel';
    const changeTime = event?.event_ts ?? payload?.event_time;
    if (payload?.type !== 'event_callback' || payload.team_id !== config.team ||
        (!leaving && event?.type !== 'member_joined_channel') || event.channel !== config.channel ||
        typeof event.user !== 'string' || !/^\d+(?:\.\d+)?$/.test(String(changeTime ?? ''))) {
      return new Response(null, { status: 200 });
    }

    try {
      if (leaving) {
        await writeMembership(event.user, changeTime, null);
        return new Response(null, { status: 200 });
      }

      const user = await lookupUser(event.user);
      if (user.is_bot || user.is_app_user) {
        const bot = await slack('auth.test', {});
        if (bot.user_id === event.user) {
          const job = preload(bot.user_id, changeTime);
          if (runInBackground) {
            runInBackground(job.catch((error) => console.error('Slack roster preload failed:', error.message)));
          } else {
            await job;
          }
        }
      } else {
        const email = rosterEmail(user);
        if (email) await writeMembership(event.user, changeTime, email);
      }
      return new Response(null, { status: 200 });
    } catch {
      return new Response(null, { status: 502 });
    }
  };
}
