import { signUpWithPassword, signInWithPassword, requestPasswordReset } from './email-auth.js';
import { mountSessionUI } from './session-ui.js';
import { createClient } from '@supabase/supabase-js';

const main = document.querySelector('main');
const crumb = document.querySelector('#crumb');
const mode = document.querySelector('.mode');
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
let client, generation = 0, disposeSession = () => {}, recovering = false;
const showError = message => {
  const error = document.querySelector('#auth-error') || document.querySelector('#session-message');
  if (error) error.textContent = message;
};

function login(message = '', signup = false) {
  disposeSession(); disposeSession = () => {};
  crumb.textContent = signup ? 'Create account' : 'Sign in'; mode.innerHTML = '';
  main.innerHTML = `<section class="auth-panel"><h1>${signup ? 'Create account' : 'Sign in'}</h1><p>${signup ? 'Verify your email once, then use your password to sign in. UHR roster approval is required.' : 'Use your email and app password.'}</p><form id="account-form"><label>Email<input type="email" name="email" autocomplete="username" required></label><label>Password<input type="password" name="password" autocomplete="${signup ? 'new-password' : 'current-password'}" ${signup ? 'minlength="8"' : ''} required></label>${signup ? '<label>Confirm password<input type="password" name="confirm" autocomplete="new-password" minlength="8" required></label>' : ''}<p id="auth-error" role="alert">${escape(message)}</p><button class="primary">${signup ? 'Create account' : 'Sign in'}</button></form><p><button id="switch-auth" class="secondary">${signup ? 'Already registered? Sign in' : 'Create an account'}</button></p>${signup ? '' : '<button id="reset-password" class="secondary">Set / reset password</button>'}</section>`;
  document.querySelector('#switch-auth').onclick = () => login('', !signup);
  document.querySelector('#account-form').onsubmit = async event => {
    event.preventDefault(); const form = event.currentTarget, button = form.querySelector('button'), values = new FormData(form);
    button.disabled = true; showError('');
    try {
      if (signup) {
        if (values.get('password') !== values.get('confirm')) throw new Error('Passwords do not match.');
        await signUpWithPassword(client, values.get('email'), values.get('password'), location.origin);
        form.reset();
        login('Check your email for the confirmation link, then sign in with your password. If you already have an account, use Set / reset password.');
      } else {
        await signInWithPassword(client, values.get('email'), values.get('password'));
        form.reset(); await updateIdentity();
      }
    } catch (error) { showError(error.message); }
    finally { button.disabled = false; }
  };
  const reset = document.querySelector('#reset-password');
  if (reset) reset.onclick = async () => {
    reset.disabled = true; showError('');
    try {
      const email = new FormData(document.querySelector('#account-form')).get('email');
      await requestPasswordReset(client, email, location.origin);
      showError('If the account exists, check its inbox for a password setup/reset link.');
    } catch (error) { showError(error.message); }
    finally { setTimeout(() => { if (reset.isConnected) reset.disabled = false; }, 60000); }
  };
}
function passwordRecovery() {
  ++generation; disposeSession(); disposeSession = () => {};
  crumb.textContent = 'Set password'; mode.innerHTML = '';
  main.innerHTML = '<section class="auth-panel"><h1>Set your password</h1><form id="recovery-form"><label>New password<input type="password" name="password" autocomplete="new-password" minlength="8" required></label><label>Confirm password<input type="password" name="confirm" autocomplete="new-password" minlength="8" required></label><p id="auth-error" role="alert"></p><button class="primary">Save password</button></form></section>';
  document.querySelector('#recovery-form').onsubmit = async event => {
    event.preventDefault(); const form = event.currentTarget, button = form.querySelector('button'), values = new FormData(form);
    button.disabled = true;
    try {
      if (values.get('password') !== values.get('confirm')) throw new Error('Passwords do not match.');
      const { error } = await client.auth.updateUser({ password: values.get('password') });
      if (error) throw error;
      form.reset(); recovering = false; await updateIdentity();
    } catch (error) { showError(error.message); }
    finally { button.disabled = false; }
  };
}

async function updateIdentity() {
  const currentGeneration = ++generation;
  disposeSession();
  disposeSession = () => {};
  crumb.textContent = 'Checking access…';
  main.innerHTML = '<section class="auth-panel"><p>Checking your account…</p></section>';
  mode.innerHTML = '';
  try {
    // Verify identity with Auth; never authorize from local session data alone.
    const { data: { user }, error } = await client.auth.getUser();
    if (currentGeneration !== generation) return;
    if (error || !user) {
      const params = new URLSearchParams(location.hash.slice(1));
      const authError = params.get('error_description') || new URLSearchParams(location.search).get('error_description');
      if (authError) history.replaceState(null, '', location.pathname);
      login(authError ? 'That sign-in link could not be used. Request a new link and try again.' : '');
      return;
    }
    const { error: claimError } = await client.rpc('claim_house_membership');
    if (currentGeneration !== generation) return;
    if (claimError) throw new Error('Membership setup is unavailable. Apply the email roster migration, then retry.');
    const { data: membership, error: membershipError } = await client
      .from('house_members').select('role').eq('user_id', user.id).maybeSingle();
    if (currentGeneration !== generation) return;
    if (membershipError) throw membershipError;
    const approved = ['admin', 'member'].includes(membership?.role);
    crumb.textContent = approved ? (membership.role === 'admin' ? 'Admin workspace' : 'Member view') : 'Access pending';
    mode.innerHTML = '<button id="sign-out" type="button">Sign out</button>';
    document.querySelector('#sign-out').onclick = async () => {
      const { error } = await client.auth.signOut();
      if (error) { showError(error.message); return; }
      ++generation;
      login();
    };
    if (approved) {
      disposeSession = mountSessionUI(client, main);
    } else {
      main.innerHTML = `<section class="auth-panel"><h1>Access pending</h1><p>${escape(user.email || '')}</p><p>Your email isn’t on the approved UHR roster. Contact UHR leadership to request access.</p><p class="muted">Make sure you signed in with the email listed on the roster. After leadership adds your email, sign out and sign in again.</p><p id="auth-error" role="alert"></p></section>`;
    }
  } catch (error) {
    if (currentGeneration !== generation) return;
    main.innerHTML = `<section class="auth-panel"><h1>Unable to check access</h1><p id="auth-error" role="alert">${escape(error.message)}</p><button id="retry-auth" class="primary">Retry</button></section>`;
    document.querySelector('#retry-auth').onclick = updateIdentity;
  }
}

let theme = localStorage.getItem('hf-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
function applyTheme() {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  document.querySelector('#theme-toggle').textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
}
document.querySelector('#theme-toggle').onclick = () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('hf-theme', theme);
  applyTheme();
};
applyTheme();
try {
  const response = await fetch('/api/config');
  const config = await response.json();
  if (!response.ok) throw new Error(config.error || 'Configuration unavailable');
  if (config.mode === 'demo') {
    await import('./app.js');
  } else {
    client = createClient(config.url, config.publishableKey, { auth: { detectSessionInUrl: true, flowType: 'implicit' } });
    recovering = location.hash.includes('type=recovery');
    client.auth.onAuthStateChange(event => {
      if (event === 'PASSWORD_RECOVERY') { recovering = true; setTimeout(passwordRecovery, 0); return; }
      // Defer async Supabase calls outside the auth event callback.
      if (!recovering && ['SIGNED_IN', 'SIGNED_OUT', 'USER_UPDATED'].includes(event)) setTimeout(updateIdentity, 0);
    });
    if (recovering) passwordRecovery(); else await updateIdentity();
  }
} catch (error) {
  main.innerHTML = `<section class="auth-panel"><h1>Setup required</h1><p role="alert">${escape(error.message)}</p></section>`;
}
