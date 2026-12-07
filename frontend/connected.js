import { mountSessionHistory } from './session-history.js';
import { readSignupProfile, signUpWithPassword, signInWithPassword, requestPasswordReset } from './email-auth.js';
import { mountMembershipApprovals, mountProfileUI } from './profile-ui.js';
import { mountAttendanceUI } from './attendance-ui.js';
import { mountSessionUI } from './session-ui.js';
import { createClient } from '@supabase/supabase-js';

const main = document.querySelector('main');
const crumb = document.querySelector('#crumb');
const mode = document.querySelector('.mode');
const themeToggle = document.querySelector('#theme-toggle');
const projector = new URLSearchParams(location.search).get('view') === 'projector';
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
let client, mountedUserId, generation = 0, disposeSession = () => {}, recovering = false;
const showError = message => {
  const error = document.querySelector('#auth-error, #profile-view:not([hidden]) #profile-message, #session-view:not([hidden]) #session-message');
  if (error) error.textContent = message;
};

function login(message = '', signup = false) {
  disposeSession(); disposeSession = () => {};
  crumb.textContent = signup ? 'Create account' : 'Sign in'; mode.innerHTML = '';
  main.innerHTML = `<section class="auth-panel">
    <h1>${signup ? 'Create account' : 'Sign in'}</h1>
    <p>${signup ? 'Verify your Georgia Tech email to create your account. UHR roster approval is required.' : 'Use your email and app password.'}</p>
    <form id="account-form">
      ${signup ? `
        <label>Full name<input name="full_name" autocomplete="name" maxlength="120" required></label>
        <label>Phone number<input type="tel" name="phone" autocomplete="tel" maxlength="40" required></label>
      ` : ''}
      <label>${signup ? 'Georgia Tech account email' : 'Email'}
        ${signup ? '<span class="muted">Use your GT username address, such as gburdell3@gatech.edu.</span>' : ''}
        <input type="email" name="email" autocomplete="username" required>
      </label>
      <label>Password<input type="password" name="password" autocomplete="${signup ? 'new-password' : 'current-password'}" ${signup ? 'minlength="8"' : ''} required></label>
      ${signup ? `
        <label>Confirm password<input type="password" name="confirm" autocomplete="new-password" minlength="8" required></label>
        <label>Office hours<textarea name="office_hours" rows="2" maxlength="500" placeholder="Days and times, or None" required></textarea></label>
        <label>Committee involvement<textarea name="committees" rows="2" maxlength="500" placeholder="Committee names, or None" required></textarea></label>
        <label>Profile picture <span class="muted">(JPEG, PNG, or WebP, up to 5 MB)</span>
          <input type="file" name="photo" accept="image/jpeg,image/png,image/webp" required>
        </label>
      ` : ''}
      <p id="auth-error" role="alert">${escape(message)}</p>
      <button class="primary">${signup ? 'Create account' : 'Sign in'}</button>
    </form>
    <p><button id="switch-auth" class="secondary">${signup ? 'Already registered? Sign in' : 'Create an account'}</button></p>
    ${signup ? '' : '<button id="reset-password" class="secondary">Set / reset password</button>'}
  </section>`;
  document.querySelector('#switch-auth').onclick = () => login('', !signup);
  document.querySelector('#account-form').onsubmit = async event => {
    event.preventDefault(); const form = event.currentTarget, button = form.querySelector('button'), values = new FormData(form);
    button.disabled = true; showError('');
    try {
      if (signup) {
        if (values.get('password') !== values.get('confirm')) throw new Error('Passwords do not match.');
        const profile = await readSignupProfile(values);
        await signUpWithPassword(client, values.get('email'), values.get('password'), location.origin, profile);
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

function mountProjector() {
  document.body.classList.add('projector-mode');
  document.title = 'House session · Projector';
  const toolbar = document.createElement('div');
  toolbar.className = 'projector-toolbar';
  toolbar.innerHTML = '<button class="secondary" type="button">Full screen</button><span role="status"></span>';
  main.before(toolbar);
  const button = toolbar.querySelector('button');
  const status = toolbar.querySelector('[role="status"]');
  button.hidden = !document.fullscreenEnabled;
  button.onclick = async () => {
    try {
      await document.documentElement.requestFullscreen();
      status.textContent = '';
    } catch {
      status.textContent = 'Full screen is unavailable. You can maximize this window on the projector.';
    }
  };
  const houseSession = mountSessionUI(client, main, { projector: true });
  return () => {
    houseSession.dispose();
    toolbar.remove();
    document.body.classList.remove('projector-mode');
    document.title = 'GT House Leadership';
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  };
}

async function updateIdentity() {
  const currentGeneration = ++generation;
  mountedUserId = null;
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
    if (projector) {
      if (membership?.role === 'admin') {
        disposeSession = mountProjector();
        mountedUserId = user.id;
      } else {
        crumb.textContent = 'Projector view';
        main.innerHTML = '<section class="auth-panel"><h1>Projector view unavailable</h1><p>Administrator access is required.</p><a href="?">Return to workspace</a></section>';
      }
      return;
    }
    const approved = ['admin', 'member'].includes(membership?.role);
    crumb.textContent = approved ? (membership.role === 'admin' ? 'Admin workspace' : 'Member view') : 'Access pending';
    mode.innerHTML = '<button id="sign-out" type="button">Sign out</button>';
    const signOut = mode.querySelector('#sign-out');
    signOut.onclick = async () => {
      const profileError = mode.querySelector('.workspace-profile-error');
      if (profileError) profileError.textContent = '';
      const { error } = await client.auth.signOut();
      if (error) {
        if (profileError) profileError.textContent = error.message;
        else showError(error.message);
        return;
      }
      ++generation;
      login();
    };
    if (approved) {
      const isAdmin = membership.role === 'admin';
      const nav = document.createElement('nav');
      nav.className = 'workspace-nav';
      nav.setAttribute('aria-label', 'Workspace');
      nav.innerHTML = '<button type="button" aria-current="page">House session</button><button type="button">Attendance</button>';
      crumb.after(nav);
      const [sessionTab, attendanceTab] = nav.querySelectorAll('button');
      const historyTab = isAdmin ? document.createElement('button') : null;
      if (historyTab) {
        historyTab.type = 'button';
        historyTab.textContent = 'Previous Sessions';
        attendanceTab.before(historyTab);
      }
      const profileMenu = document.createElement('details');
      profileMenu.className = 'workspace-profile';
      profileMenu.innerHTML = `<summary aria-label="Profile">
          <span class="workspace-avatar" aria-hidden="true"><img alt="" hidden></span>
        </summary>
        <div class="workspace-profile-actions">
          <button type="button">View profile</button>
          <p class="workspace-profile-error" role="alert"></p>
        </div>`;
      const summary = profileMenu.querySelector('summary');
      const avatar = summary.querySelector('img');
      avatar.onload = () => { avatar.hidden = false; };
      avatar.onerror = () => { avatar.hidden = true; };
      const profileTab = profileMenu.querySelector('button');
      const approvalsTab = isAdmin ? document.createElement('button') : null;
      if (approvalsTab) {
        approvalsTab.type = 'button';
        approvalsTab.textContent = 'Membership approvals';
        profileTab.after(approvalsTab);
      }
      (approvalsTab ?? profileTab).after(signOut);
      mode.replaceChildren(profileMenu);

      const menuListeners = new AbortController();
      const { signal } = menuListeners;
      document.addEventListener('click', event => {
        if (!profileMenu.contains(event.target)) profileMenu.open = false;
      }, { signal });
      profileMenu.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !profileMenu.open) return;
        event.preventDefault();
        profileMenu.open = false;
        summary.focus();
      }, { signal });
      main.innerHTML = '<div id="session-view"></div><div id="attendance-view" hidden></div><div id="profile-view" hidden></div>';
      const sessionView = main.querySelector('#session-view');
      const profileView = main.querySelector('#profile-view');
      const attendanceView = main.querySelector('#attendance-view');
      const approvalsView = approvalsTab ? document.createElement('div') : null;
      if (approvalsView) {
        approvalsView.hidden = true;
        profileView.after(approvalsView);
      }
      const approvals = approvalsView && mountMembershipApprovals(client, approvalsView);
      const historyView = historyTab ? document.createElement('div') : null;
      if (historyView) {
        historyView.hidden = true;
        attendanceView.before(historyView);
      }
      const openHistory = historyView && mountSessionHistory(client, historyView);
      const houseSession = mountSessionUI(client, sessionView, { onAttendance: () => showTab('attendance') });
      const profile = mountProfileUI(client, profileView, user.email, photo => {
        avatar.hidden = true;
        if (photo) avatar.src = photo;
        else avatar.removeAttribute('src');
      });
      void profile.open();
      const attendance = mountAttendanceUI(client, attendanceView, isAdmin, houseSession.refresh);
      function showTab(which) {
        sessionView.hidden = which !== 'session';
        attendanceView.hidden = which !== 'attendance';
        profileView.hidden = which !== 'profile';
        if (historyView) historyView.hidden = which !== 'history';
        if (approvalsView) approvalsView.hidden = which !== 'approvals';
        for (const [tab, name] of [[sessionTab, 'session'], [historyTab, 'history'], [attendanceTab, 'attendance'], [profileTab, 'profile'], [approvalsTab, 'approvals']]) {
          if (!tab) continue;
          if (name === which) tab.setAttribute('aria-current', 'page');
          else tab.removeAttribute('aria-current');
        }
        if (which === 'history') void openHistory();
        if (which === 'profile') void profile.open();
        if (which === 'approvals') void approvals.open();
        if (which === 'session') void houseSession.refresh();
        if (which === 'attendance') attendance.open(); else attendance.close();
      }
      sessionTab.onclick = () => showTab('session');
      if (historyTab) historyTab.onclick = () => showTab('history');
      attendanceTab.onclick = () => showTab('attendance');
      function openProfileMenuPage(page) {
        showTab(page);
        profileMenu.open = false;
        summary.focus();
      }
      profileTab.onclick = () => openProfileMenuPage('profile');
      if (approvalsTab) approvalsTab.onclick = () => openProfileMenuPage('approvals');
      mountedUserId = user.id;
      disposeSession = () => {
        houseSession.dispose();
        profile.dispose();
        approvals?.dispose();
        attendance.dispose();
        nav.remove();
        menuListeners.abort();
        profileMenu.remove();
      };
    } else {
      main.innerHTML = `<section class="auth-panel"><h1>Access pending</h1><p>${escape(user.email || '')}</p><p>Verified accounts can link through a matching Slack email. If your account can’t link, UHR leadership can approve it as a voting member.</p><p class="muted">After your account is approved or your Slack email is linked, check your access again.</p><button class="secondary" id="check-access" type="button">Check access</button><p id="auth-error" role="alert"></p></section>`;
      document.querySelector('#check-access').onclick = updateIdentity;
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
  const nextTheme = theme === 'dark' ? 'Light mode' : 'Dark mode';
  themeToggle.textContent = nextTheme;
  themeToggle.setAttribute('aria-label', `Switch to ${nextTheme.toLowerCase()}`);
}
themeToggle.onclick = () => {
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
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') { recovering = true; setTimeout(passwordRecovery, 0); return; }
      // Supabase can emit SIGNED_IN again when an existing session regains focus.
      if (event === 'SIGNED_IN' && mountedUserId && session?.user.id === mountedUserId) return;
      // Defer async Supabase calls outside the auth event callback.
      if (!recovering && ['SIGNED_IN', 'SIGNED_OUT', 'USER_UPDATED'].includes(event)) setTimeout(updateIdentity, 0);
    });
    if (recovering) passwordRecovery(); else await updateIdentity();
  }
} catch (error) {
  main.innerHTML = `<section class="auth-panel"><h1>Setup required</h1><p role="alert">${escape(error.message)}</p></section>`;
}
