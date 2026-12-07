import { readSignupProfile } from './email-auth.js';

export function mountProfileUI(client, panel, email, onPhotoChange) {
  panel.innerHTML = `
    <h1>Profile</h1>
    <section class="profile-attendance" aria-labelledby="attendance-title">
      <h2 id="attendance-title">Meeting attendance</h2>
      <dl>
        <div><dt>Attended</dt><dd id="meetings-attended">—</dd></div>
        <div><dt>Missed</dt><dd id="meetings-missed">—</dd></div>
      </dl>
      <p id="attendance-note" class="muted"></p>
    </section>
    <section class="auth-panel profile-details" aria-labelledby="profile-details-title">
      <h2 id="profile-details-title">Profile details</h2>
      <p>Account email <strong id="profile-email"></strong></p>
      <img class="profile-photo" alt="Your profile picture" hidden>
      <form id="profile-form">
        <fieldset disabled>
          <label>Full name<input name="full_name" autocomplete="name" maxlength="120" required></label>
          <label>Phone number<input type="tel" name="phone" autocomplete="tel" maxlength="40" required></label>
          <label>Office hours<textarea name="office_hours" rows="2" maxlength="500" placeholder="Days and times, or None" required></textarea></label>
          <label>Committee involvement<textarea name="committees" rows="2" maxlength="500" placeholder="Committee names, or None" required></textarea></label>
          <label>Update profile picture <span class="muted">(JPEG, PNG, or WebP, up to 5 MB)</span>
            <input type="file" name="photo" accept="image/jpeg,image/png,image/webp">
          </label>
          <button class="primary">Save profile</button>
        </fieldset>
      </form>
      <p id="profile-message" role="status"></p>
      <button class="secondary" id="retry-profile" type="button" hidden>Retry</button>
    </section>`;
  const form = panel.querySelector('form');
  const fields = form.querySelector('fieldset');
  const photo = panel.querySelector('img');
  const message = panel.querySelector('#profile-message');
  const retry = panel.querySelector('#retry-profile');
  panel.querySelector('#profile-email').textContent = email ?? '';
  let disposed = false;
  let loading = false;
  let refreshPending = false;
  let loaded = false;

  function showPhoto(src) {
    photo.hidden = !src;
    if (src) photo.src = src;
    else photo.removeAttribute('src');
    onPhotoChange(src);
  }

  async function open() {
    if (disposed) return;
    if (loading) { refreshPending = true; return; }
    loading = true;
    retry.hidden = true;
    if (!loaded) message.textContent = 'Loading profile…';
    try {
      const { data, error } = await client.rpc('read_my_house_profile');
      if (disposed) return;
      if (error) throw error;
      const { profile, attended, missed } = data;
      if (!loaded) {
        for (const name of ['full_name', 'phone', 'office_hours', 'committees']) {
          form.elements.namedItem(name).value = profile?.[name] ?? '';
        }
        showPhoto(profile?.photo);
        fields.disabled = false;
        message.textContent = '';
        loaded = true;
      }
      panel.querySelector('#meetings-attended').textContent = attended;
      panel.querySelector('#meetings-missed').textContent = missed;
      panel.querySelector('#attendance-note').textContent = attended + missed
        ? 'Based on recorded attendance for completed House meetings.'
        : 'No attendance has been recorded for you yet.';
    } catch (error) {
      if (disposed) return;
      message.textContent = error.message;
      retry.hidden = false;
    } finally {
      loading = false;
      if (refreshPending) {
        refreshPending = false;
        void open();
      }
    }
  }

  retry.onclick = open;
  form.onsubmit = async event => {
    event.preventDefault();
    const values = new FormData(form);
    fields.disabled = true;
    message.textContent = 'Saving profile…';
    try {
      const profile = await readSignupProfile(values, { requirePhoto: false });
      if (disposed) return;
      const { error } = await client.rpc('save_my_house_profile', { p_profile: profile });
      if (disposed) return;
      if (error) throw error;
      if (profile.photo) showPhoto(profile.photo);
      form.elements.namedItem('photo').value = '';
      message.textContent = 'Profile saved.';
    } catch (error) {
      if (!disposed) message.textContent = error.message;
    } finally {
      if (!disposed) fields.disabled = false;
    }
  };

  return { open, dispose() { disposed = true; } };
}

export function mountMembershipApprovals(client, panel) {
  panel.innerHTML = `
    <h1>Membership approvals</h1>
    <section class="profile-approvals" aria-label="Pending UHR accounts">
      <p>Approve verified UHR voting members and link their Slack entry. If a linked member leaves the Slack channel, their voting access is deactivated.</p>
      <button class="secondary" type="button">Refresh approvals</button>
      <p role="status"></p>
      <fieldset>
        <h2>Awaiting approval</h2>
        <ul data-pending></ul>
        <h2>Voting members without a Slack link</h2>
        <ul data-unlinked></ul>
      </fieldset>
    </section>`;
  let disposed = false;
  const refresh = panel.querySelector('button');
  const message = panel.querySelector('[role="status"]');
  const fields = panel.querySelector('fieldset');
  const pending = panel.querySelector('[data-pending]');
  const unlinked = panel.querySelector('[data-unlinked]');

  function renderAccounts(list, accounts, entries, isPending) {
    if (!accounts.length) {
      const empty = document.createElement('li');
      empty.textContent = isPending ? 'No accounts are awaiting approval.' : 'All eligible voting members are linked.';
      list.replaceChildren(empty);
      return;
    }

    list.replaceChildren(...accounts.map(account => {
      const row = document.createElement('li');
      const identity = document.createElement('span');
      identity.textContent = account.full_name ? `${account.full_name} (${account.email})` : account.email;
      const form = document.createElement('form');
      const label = document.createElement('label');
      label.textContent = 'Slack entry';
      const select = document.createElement('select');
      select.required = !isPending;
      select.add(new Option(isPending ? 'Approve without a Slack link' : 'Select a Slack entry', ''));
      for (const entry of entries) select.add(new Option(entry.email, entry.id));
      select.value = entries.find(entry => entry.email === account.email)?.id ?? '';
      label.append(select);
      const submit = document.createElement('button');
      submit.className = 'primary';
      submit.textContent = isPending ? 'Approve voting member' : 'Link Slack entry';
      submit.disabled = !isPending && !entries.length;
      form.append(label, submit);
      form.onsubmit = event => {
        event.preventDefault();
        return run(account, entries.find(entry => entry.id === select.value), isPending);
      };
      row.append(identity, form);
      return row;
    }));
  }

  async function run(account, entry, isPending) {
    if (disposed || refresh.disabled) return;
    refresh.disabled = fields.disabled = true;
    message.textContent = account ? 'Saving membership…' : 'Loading approvals…';
    try {
      if (account) {
        const identity = { p_user_id: account.user_id, p_email: account.email };
        const { error } = entry
          ? await client.rpc('link_house_membership_to_slack', {
              ...identity, p_slack_user_id: entry.id, p_slack_email: entry.email, p_approve: isPending,
            })
          : await client.rpc('approve_house_membership', identity);
        if (error) throw error;
      }

      if (disposed) return;
      const { data, error } = await client.rpc('read_house_membership_review');
      if (disposed) return;
      if (error) throw error;

      renderAccounts(pending, data.pending, data.slack_entries, true);
      renderAccounts(unlinked, data.unlinked, data.slack_entries, false);
      message.textContent = account ? `${account.email} ${entry ? 'linked to Slack' : 'approved'}.` : '';
    } catch (error) {
      if (disposed) return;
      message.textContent = error.code === 'PGRST202'
        ? 'Membership approvals are unavailable until the Supabase Slack membership linking migration is applied.'
        : error.message;
    } finally {
      if (!disposed) refresh.disabled = fields.disabled = false;
    }
  }

  refresh.onclick = () => run();
  return { open: () => run(), dispose() { disposed = true; } };
}
