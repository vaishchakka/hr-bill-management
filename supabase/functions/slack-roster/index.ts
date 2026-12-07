import { slackRosterHandler } from './handler.mjs';

Deno.serve(slackRosterHandler({
  signingSecret: Deno.env.get('SLACK_SIGNING_SECRET'),
  channel: Deno.env.get('SLACK_ROSTER_CHANNEL_ID'),
  team: Deno.env.get('SLACK_ROSTER_TEAM_ID'),
  botToken: Deno.env.get('SLACK_BOT_TOKEN'),
  supabaseUrl: Deno.env.get('SUPABASE_URL'),
  serviceKey: Deno.env.get('SLACK_ROSTER_SUPABASE_SECRET_KEY'),
}, fetch, (job: Promise<void>) => EdgeRuntime.waitUntil(job)));
