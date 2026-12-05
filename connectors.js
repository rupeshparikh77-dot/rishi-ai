// ─────────────────────────────────────────────────────────────
// Per-user OAuth connector DIRECTORY (95+ providers).
// Each user links their OWN account; we store their token and the
// tools use it on their behalf. Nothing is shared between users.
//
// To enable a provider, register an OAuth app with that service and set:
//   CONN_<ID>_CLIENT_ID  and  CONN_<ID>_CLIENT_SECRET   (env vars)
// where <ID> is the provider id upper-cased (e.g. CONN_GITHUB_CLIENT_ID).
// Its redirect/callback URL is:  {APP_URL}/api/connectors/<id>/callback
// A few providers that need a tenant/shop domain also read CONN_<ID>_DOMAIN.
//
// Standard OAuth2 "authorization code" flow is used. Some providers that
// require PKCE or non-standard token exchanges may need extra work.
// ─────────────────────────────────────────────────────────────
const config = require('./config');

// [id, label, authUrl, tokenUrl, scope, extraAuthParams]
const DATA = [
  ['google', 'Google', 'https://accounts.google.com/o/oauth2/v2/auth', 'https://oauth2.googleapis.com/token', 'openid email profile https://www.googleapis.com/auth/drive.readonly', { access_type: 'offline', prompt: 'consent' }],
  ['gmail', 'Gmail', 'https://accounts.google.com/o/oauth2/v2/auth', 'https://oauth2.googleapis.com/token', 'https://www.googleapis.com/auth/gmail.readonly', { access_type: 'offline', prompt: 'consent' }],
  ['google_calendar', 'Google Calendar', 'https://accounts.google.com/o/oauth2/v2/auth', 'https://oauth2.googleapis.com/token', 'https://www.googleapis.com/auth/calendar.readonly', { access_type: 'offline', prompt: 'consent' }],
  ['google_drive', 'Google Drive', 'https://accounts.google.com/o/oauth2/v2/auth', 'https://oauth2.googleapis.com/token', 'https://www.googleapis.com/auth/drive.readonly', { access_type: 'offline', prompt: 'consent' }],
  ['youtube', 'YouTube', 'https://accounts.google.com/o/oauth2/v2/auth', 'https://oauth2.googleapis.com/token', 'https://www.googleapis.com/auth/youtube.readonly', { access_type: 'offline', prompt: 'consent' }],
  ['github', 'GitHub', 'https://github.com/login/oauth/authorize', 'https://github.com/login/oauth/access_token', 'repo read:user'],
  ['gitlab', 'GitLab', 'https://gitlab.com/oauth/authorize', 'https://gitlab.com/oauth/token', 'read_api read_user'],
  ['bitbucket', 'Bitbucket', 'https://bitbucket.org/site/oauth2/authorize', 'https://bitbucket.org/site/oauth2/access_token', 'account repository'],
  ['gitee', 'Gitee', 'https://gitee.com/oauth/authorize', 'https://gitee.com/oauth/token', 'user_info projects'],
  ['microsoft', 'Microsoft', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', 'https://login.microsoftonline.com/common/oauth2/v2.0/token', 'openid email profile offline_access User.Read'],
  ['outlook', 'Outlook', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', 'https://login.microsoftonline.com/common/oauth2/v2.0/token', 'openid offline_access Mail.Read'],
  ['onedrive', 'OneDrive', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', 'https://login.microsoftonline.com/common/oauth2/v2.0/token', 'openid offline_access Files.Read'],
  ['microsoft_teams', 'Microsoft Teams', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', 'https://login.microsoftonline.com/common/oauth2/v2.0/token', 'openid offline_access Team.ReadBasic.All'],
  ['slack', 'Slack', 'https://slack.com/oauth/v2/authorize', 'https://slack.com/api/oauth.v2.access', 'channels:read chat:write', { user_scope: 'identity.basic' }],
  ['discord', 'Discord', 'https://discord.com/api/oauth2/authorize', 'https://discord.com/api/oauth2/token', 'identify guilds'],
  ['spotify', 'Spotify', 'https://accounts.spotify.com/authorize', 'https://accounts.spotify.com/api/token', 'user-read-email user-read-private'],
  ['dropbox', 'Dropbox', 'https://www.dropbox.com/oauth2/authorize', 'https://api.dropboxapi.com/oauth2/token', 'account_info.read files.metadata.read', { token_access_type: 'offline' }],
  ['box', 'Box', 'https://account.box.com/api/oauth2/authorize', 'https://api.box.com/oauth2/token', 'root_readonly'],
  ['notion', 'Notion', 'https://api.notion.com/v1/oauth/authorize', 'https://api.notion.com/v1/oauth/token', '', { owner: 'user' }],
  ['linear', 'Linear', 'https://linear.app/oauth/authorize', 'https://api.linear.app/oauth/token', 'read'],
  ['asana', 'Asana', 'https://app.asana.com/-/oauth_authorize', 'https://app.asana.com/-/oauth_token', 'default'],
  ['atlassian', 'Jira / Confluence', 'https://auth.atlassian.com/authorize', 'https://auth.atlassian.com/oauth/token', 'read:jira-work read:confluence-content.summary offline_access', { audience: 'api.atlassian.com', prompt: 'consent' }],
  ['clickup', 'ClickUp', 'https://app.clickup.com/api', 'https://api.clickup.com/api/v2/oauth/token', ''],
  ['monday', 'monday.com', 'https://auth.monday.com/oauth2/authorize', 'https://auth.monday.com/oauth2/token', 'me:read boards:read'],
  ['todoist', 'Todoist', 'https://todoist.com/oauth/authorize', 'https://todoist.com/oauth/access_token', 'data:read'],
  ['basecamp', 'Basecamp', 'https://launchpad.37signals.com/authorization/new', 'https://launchpad.37signals.com/authorization/token', '', { type: 'web_server' }],
  ['smartsheet', 'Smartsheet', 'https://app.smartsheet.com/b/authorize', 'https://api.smartsheet.com/2.0/token', 'READ_SHEETS'],
  ['airtable', 'Airtable', 'https://airtable.com/oauth2/v1/authorize', 'https://airtable.com/oauth2/v1/token', 'data.records:read schema.bases:read'],
  ['figma', 'Figma', 'https://www.figma.com/oauth', 'https://api.figma.com/v1/oauth/token', 'file_read'],
  ['miro', 'Miro', 'https://miro.com/oauth/authorize', 'https://api.miro.com/v1/oauth/token', ''],
  ['mural', 'Mural', 'https://app.mural.co/api/public/v1/authorization/oauth2/', 'https://app.mural.co/api/public/v1/authorization/oauth2/token', ''],
  ['canva', 'Canva', 'https://www.canva.com/api/oauth/authorize', 'https://api.canva.com/rest/v1/oauth/token', 'profile:read'],
  ['webflow', 'Webflow', 'https://webflow.com/oauth/authorize', 'https://api.webflow.com/oauth/access_token', 'sites:read'],
  ['wix', 'Wix', 'https://www.wix.com/oauth/authorize', 'https://www.wix.com/oauth/access', ''],
  ['contentful', 'Contentful', 'https://be.contentful.com/oauth/authorize', 'https://be.contentful.com/oauth/token', 'content_management_read'],
  ['wordpress', 'WordPress.com', 'https://public-api.wordpress.com/oauth2/authorize', 'https://public-api.wordpress.com/oauth2/token', 'global'],
  ['medium', 'Medium', 'https://medium.com/m/oauth/authorize', 'https://api.medium.com/v1/tokens', 'basicProfile'],
  ['buffer', 'Buffer', 'https://bufferapp.com/oauth2/authorize', 'https://api.bufferapp.com/1/oauth2/token.json', ''],
  ['typeform', 'Typeform', 'https://api.typeform.com/oauth/authorize', 'https://api.typeform.com/oauth/token', 'forms:read responses:read'],
  ['salesforce', 'Salesforce', 'https://login.salesforce.com/services/oauth2/authorize', 'https://login.salesforce.com/services/oauth2/token', 'api refresh_token'],
  ['hubspot', 'HubSpot', 'https://app.hubspot.com/oauth/authorize', 'https://api.hubapi.com/oauth/v1/token', 'crm.objects.contacts.read'],
  ['pipedrive', 'Pipedrive', 'https://oauth.pipedrive.com/oauth/authorize', 'https://oauth.pipedrive.com/oauth/token', ''],
  ['zoho', 'Zoho', 'https://accounts.zoho.com/oauth/v2/auth', 'https://accounts.zoho.com/oauth/v2/token', 'AaaServer.profile.READ', { access_type: 'offline', prompt: 'consent' }],
  ['intercom', 'Intercom', 'https://app.intercom.com/oauth', 'https://api.intercom.io/auth/eagle/token', ''],
  ['front', 'Front', 'https://app.frontapp.com/oauth/authorize', 'https://app.frontapp.com/oauth/token', ''],
  ['calendly', 'Calendly', 'https://auth.calendly.com/oauth/authorize', 'https://auth.calendly.com/oauth/token', 'default'],
  ['mailchimp', 'Mailchimp', 'https://login.mailchimp.com/oauth2/authorize', 'https://login.mailchimp.com/oauth2/token', ''],
  ['klaviyo', 'Klaviyo', 'https://www.klaviyo.com/oauth/authorize', 'https://a.klaviyo.com/oauth/token', 'accounts:read', { response_type: 'code' }],
  ['convertkit', 'ConvertKit', 'https://app.convertkit.com/oauth/authorize', 'https://api.convertkit.com/oauth/token', ''],
  ['quickbooks', 'QuickBooks', 'https://appcenter.intuit.com/connect/oauth2', 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', 'com.intuit.quickbooks.accounting'],
  ['xero', 'Xero', 'https://login.xero.com/identity/connect/authorize', 'https://identity.xero.com/connect/token', 'openid profile email accounting.transactions offline_access'],
  ['paypal', 'PayPal', 'https://www.paypal.com/signin/authorize', 'https://api-m.paypal.com/v1/oauth2/token', 'openid email'],
  ['square', 'Square', 'https://connect.squareup.com/oauth2/authorize', 'https://connect.squareup.com/oauth2/token', 'MERCHANT_PROFILE_READ'],
  ['gusto', 'Gusto', 'https://api.gusto.com/oauth/authorize', 'https://api.gusto.com/oauth/token', ''],
  ['harvest', 'Harvest', 'https://id.getharvest.com/oauth2/authorize', 'https://id.getharvest.com/api/v2/oauth2/token', ''],
  ['docusign', 'DocuSign', 'https://account.docusign.com/oauth/auth', 'https://account.docusign.com/oauth/token', 'signature'],
  ['pandadoc', 'PandaDoc', 'https://app.pandadoc.com/oauth2/authorize', 'https://api.pandadoc.com/oauth2/access_token', 'read'],
  ['dropbox_sign', 'Dropbox Sign', 'https://app.hellosign.com/oauth/authorize', 'https://app.hellosign.com/oauth/token', 'basic_account_info'],
  ['clio', 'Clio', 'https://app.clio.com/oauth/authorize', 'https://app.clio.com/oauth/token', ''],
  ['zendesk', 'Zendesk', 'https://{domain}/oauth/authorizations/new', 'https://{domain}/oauth/tokens', 'read'],
  ['freshdesk', 'Freshdesk', 'https://{domain}/oauth/authorize', 'https://{domain}/oauth/token', ''],
  ['shopify', 'Shopify', 'https://{domain}/admin/oauth/authorize', 'https://{domain}/admin/oauth/access_token', 'read_products read_orders'],
  ['okta', 'Okta', 'https://{domain}/oauth2/v1/authorize', 'https://{domain}/oauth2/v1/token', 'openid profile email'],
  ['auth0', 'Auth0', 'https://{domain}/authorize', 'https://{domain}/oauth/token', 'openid profile email'],
  ['twitch', 'Twitch', 'https://id.twitch.tv/oauth2/authorize', 'https://id.twitch.tv/oauth2/token', 'user:read:email'],
  ['reddit', 'Reddit', 'https://www.reddit.com/api/v1/authorize', 'https://www.reddit.com/api/v1/access_token', 'identity read', { duration: 'permanent' }],
  ['linkedin', 'LinkedIn', 'https://www.linkedin.com/oauth/v2/authorization', 'https://www.linkedin.com/oauth/v2/accessToken', 'r_liteprofile r_emailaddress'],
  ['twitter', 'X (Twitter)', 'https://twitter.com/i/oauth2/authorize', 'https://api.twitter.com/2/oauth2/token', 'tweet.read users.read offline.access'],
  ['facebook', 'Facebook', 'https://www.facebook.com/v19.0/dialog/oauth', 'https://graph.facebook.com/v19.0/oauth/access_token', 'email public_profile'],
  ['instagram', 'Instagram', 'https://api.instagram.com/oauth/authorize', 'https://api.instagram.com/oauth/access_token', 'user_profile'],
  ['pinterest', 'Pinterest', 'https://www.pinterest.com/oauth/', 'https://api.pinterest.com/v5/oauth/token', 'boards:read pins:read'],
  ['tiktok', 'TikTok', 'https://www.tiktok.com/v2/auth/authorize/', 'https://open.tiktokapis.com/v2/oauth/token/', 'user.info.basic'],
  ['snapchat', 'Snapchat', 'https://accounts.snapchat.com/login/oauth2/authorize', 'https://accounts.snapchat.com/login/oauth2/access_token', 'user.display_name'],
  ['tumblr', 'Tumblr', 'https://www.tumblr.com/oauth2/authorize', 'https://api.tumblr.com/v2/oauth2/token', 'basic'],
  ['vimeo', 'Vimeo', 'https://api.vimeo.com/oauth/authorize', 'https://api.vimeo.com/oauth/access_token', 'public'],
  ['soundcloud', 'SoundCloud', 'https://secure.soundcloud.com/authorize', 'https://secure.soundcloud.com/oauth/token', ''],
  ['patreon', 'Patreon', 'https://www.patreon.com/oauth2/authorize', 'https://www.patreon.com/api/oauth2/token', 'identity'],
  ['gumroad', 'Gumroad', 'https://gumroad.com/oauth/authorize', 'https://api.gumroad.com/oauth/token', 'view_profile'],
  ['coinbase', 'Coinbase', 'https://www.coinbase.com/oauth/authorize', 'https://api.coinbase.com/oauth/token', 'wallet:user:read'],
  ['eventbrite', 'Eventbrite', 'https://www.eventbrite.com/oauth/authorize', 'https://www.eventbrite.com/oauth/token', ''],
  ['unsplash', 'Unsplash', 'https://unsplash.com/oauth/authorize', 'https://unsplash.com/oauth/token', 'public'],
  ['imgur', 'Imgur', 'https://api.imgur.com/oauth2/authorize', 'https://api.imgur.com/oauth2/token', ''],
  ['dribbble', 'Dribbble', 'https://dribbble.com/oauth/authorize', 'https://dribbble.com/oauth/token', 'public'],
  ['adobe', 'Adobe', 'https://ims-na1.adobelogin.com/ims/authorize/v2', 'https://ims-na1.adobelogin.com/ims/token/v3', 'openid'],
  ['strava', 'Strava', 'https://www.strava.com/oauth/authorize', 'https://www.strava.com/oauth/token', 'read,activity:read'],
  ['fitbit', 'Fitbit', 'https://www.fitbit.com/oauth2/authorize', 'https://api.fitbit.com/oauth2/token', 'activity profile'],
  ['zoom', 'Zoom', 'https://zoom.us/oauth/authorize', 'https://zoom.us/oauth/token', ''],
  ['webex', 'Webex', 'https://webexapis.com/v1/authorize', 'https://webexapis.com/v1/access_token', 'spark:people_read'],
  ['ringcentral', 'RingCentral', 'https://platform.ringcentral.com/restapi/oauth/authorize', 'https://platform.ringcentral.com/restapi/oauth/token', ''],
  ['digitalocean', 'DigitalOcean', 'https://cloud.digitalocean.com/v1/oauth/authorize', 'https://cloud.digitalocean.com/v1/oauth/token', 'read'],
  ['heroku', 'Heroku', 'https://id.heroku.com/oauth/authorize', 'https://id.heroku.com/oauth/token', 'read'],
  ['vercel', 'Vercel', 'https://vercel.com/oauth/authorize', 'https://api.vercel.com/v2/oauth/access_token', ''],
  ['netlify', 'Netlify', 'https://app.netlify.com/authorize', 'https://api.netlify.com/oauth/token', ''],
  ['cloudflare', 'Cloudflare', 'https://dash.cloudflare.com/oauth2/auth', 'https://dash.cloudflare.com/oauth2/token', ''],
  ['sentry', 'Sentry', 'https://sentry.io/oauth/authorize/', 'https://sentry.io/oauth/token/', 'org:read project:read'],
  ['pagerduty', 'PagerDuty', 'https://identity.pagerduty.com/oauth/authorize', 'https://identity.pagerduty.com/oauth/token', ''],
  ['datadog', 'Datadog', 'https://app.datadoghq.com/oauth2/v1/authorize', 'https://api.datadoghq.com/oauth2/v1/token', ''],
  ['snyk', 'Snyk', 'https://app.snyk.io/oauth2/authorize', 'https://api.snyk.io/oauth2/token', ''],
  ['lever', 'Lever', 'https://auth.lever.co/authorize', 'https://auth.lever.co/oauth/token', ''],
  ['stripe', 'Stripe', 'https://connect.stripe.com/oauth/authorize', 'https://connect.stripe.com/oauth/token', 'read_only'],
];

const LEGACY = {
  github: { id: 'GITHUB_OAUTH_CLIENT_ID', secret: 'GITHUB_OAUTH_CLIENT_SECRET' },
  stripe: { id: 'STRIPE_CONNECT_CLIENT_ID', secret: null }, // secret = Stripe secret key
  google: { id: 'GOOGLE_CLIENT_ID', secret: 'GOOGLE_CLIENT_SECRET' },
};

function envId(id) { return 'CONN_' + id.toUpperCase().replace(/[^A-Z0-9]/g, '_'); }

function build(id, label, authUrl, tokenUrl, scope, extra) {
  const needsDomain = /\{domain\}/.test(authUrl + tokenUrl);
  const legacy = LEGACY[id] || {};
  return {
    id, label, scope, extra: extra || null, needsDomain,
    clientId() { return process.env[envId(id) + '_CLIENT_ID'] || (legacy.id && process.env[legacy.id]) || null; },
    clientSecret() {
      if (id === 'stripe') return config.stripe.secretKey || null;
      return process.env[envId(id) + '_CLIENT_SECRET'] || (legacy.secret && process.env[legacy.secret]) || null;
    },
    domain() { return process.env[envId(id) + '_DOMAIN'] || null; },
    available() { return Boolean(this.clientId() && this.clientSecret() && (!needsDomain || this.domain())); },
    authUrlResolved() { return needsDomain ? authUrl.replace('{domain}', this.domain() || '') : authUrl; },
    tokenUrlResolved() { return needsDomain ? tokenUrl.replace('{domain}', this.domain() || '') : tokenUrl; },
    async exchange(code, redirectUri) {
      if (id === 'stripe') {
        const body = new URLSearchParams({ client_secret: config.stripe.secretKey, code, grant_type: 'authorization_code' });
        const r = await fetch(this.tokenUrlResolved(), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
        const j = await r.json();
        if (!j.access_token) throw new Error(j.error_description || j.error || 'Token exchange failed');
        return { accessToken: j.access_token, meta: { stripe_user_id: j.stripe_user_id } };
      }
      const body = new URLSearchParams({
        client_id: this.clientId(), client_secret: this.clientSecret(),
        code, redirect_uri: redirectUri, grant_type: 'authorization_code',
      });
      const r = await fetch(this.tokenUrlResolved(), {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body,
      });
      const text = await r.text();
      let j;
      try { j = JSON.parse(text); } catch (_) { j = Object.fromEntries(new URLSearchParams(text)); }
      if (!j.access_token) throw new Error(j.error_description || j.error || 'Token exchange failed');
      return { accessToken: j.access_token, meta: j.refresh_token ? { refresh_token: j.refresh_token } : {} };
    },
  };
}

const REGISTRY = {};
for (const row of DATA) REGISTRY[row[0]] = build(row[0], row[1], row[2], row[3], row[4], row[5]);

function get(provider) { return REGISTRY[provider]; }

function list() {
  return Object.values(REGISTRY).map((c) => ({ id: c.id, label: c.label, available: c.available() }));
}

function authorizeUrl(provider, redirectUri, state) {
  const c = REGISTRY[provider];
  const params = { client_id: c.clientId(), redirect_uri: redirectUri, scope: c.scope, state, response_type: 'code' };
  Object.assign(params, c.extra || {});
  return c.authUrlResolved() + '?' + new URLSearchParams(params).toString();
}

module.exports = { REGISTRY, get, list, authorizeUrl };
