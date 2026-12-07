import { mountAttendanceReport } from './attendance-report.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = value => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function mountAttendanceUI(client, root, isAdmin, onCheckIn) {
  let disposed = false, visible = false, timer, state, offset = 0, reading = false, checkInStatus, reloadManagement;
  root.innerHTML = `<h1>Attendance</h1>
    ${isAdmin ? `<nav class="attendance-nav" aria-label="Attendance views">
      <button type="button" class="secondary" data-view="check-in" aria-current="page">Check-in</button>
      <button type="button" class="secondary" data-view="management">Management</button>
    </nav>` : ''}
    <div id="attendance-live">
      <p class="muted">${isAdmin ? 'Open attendance during a house session and display the code for check-in.' : 'Enter the code displayed at the meeting.'}</p>
      <p id="attendance-message" role="status"></p>
      <div id="attendance-content"><p>Loading attendance…</p></div>
      <div id="attendance-check-in"></div>
    </div>
    ${isAdmin ? '<div id="attendance-management" hidden><div id="attendance-report"></div><div id="attendance-history"></div></div>' : ''}`;
  if (isAdmin) {
    const live = root.querySelector('#attendance-live');
    const management = root.querySelector('#attendance-management');
    const loadReport = mountAttendanceReport(root.querySelector('#attendance-report'), () => rpc('read_attendance_report'));
    reloadManagement = () => {
      if (!management.hidden) void loadReport();
    };
    const buttons = root.querySelectorAll('[data-view]');
    for (const button of buttons) {
      button.onclick = () => {
        const managing = button.dataset.view === 'management';
        if (managing === !management.hidden) return;
        live.hidden = managing;
        management.hidden = !managing;
        for (const item of buttons) {
          if (item === button) item.setAttribute('aria-current', 'page');
          else item.removeAttribute('aria-current');
        }
        reloadManagement();
      };
    }
  }
  const content = root.querySelector('#attendance-content');
  const checkIn = root.querySelector('#attendance-check-in');
  const history = root.querySelector('#attendance-history');
  const message = root.querySelector('#attendance-message');
  async function rpc(name, args) {
    const { data, error } = await client.rpc(name, args);
    if (error) throw new Error(error.message || 'Attendance is unavailable.');
    if (data?.error) throw new Error(data.error);
    return data;
  }
  function showMessage(text, error = false) { message.textContent = text; message.setAttribute('role', error ? 'alert' : 'status'); }
  function render() {
    if (!state) return;
    if (isAdmin) {
      const active = state.open;
      content.innerHTML = `<section class="attendance-card"><div class="attendance-heading"><div><h2>${active ? 'Attendance is open' : 'Attendance is closed'}</h2><p class="muted">${active ? 'Show this screen to members. The code changes every 15 seconds.' : 'Start a house session before opening attendance.'}</p></div><button type="button" class="${active ? 'secondary' : 'primary'}" id="attendance-toggle">${active ? 'Close attendance' : 'Start attendance'}</button></div>${active ? `<div class="attendance-code" aria-label="Attendance code">${esc(state.code)}</div><div class="attendance-progress"><span></span></div><p class="muted" id="attendance-countdown"></p>` : ''}</section>`;
      history.innerHTML = `<h2>Attendance history</h2>${state.history.length ? state.history.map(item => `<section class="attendance-card"><h3>${esc(date(item.started_at))}</h3><p class="muted">${item.ended_at || !item.meeting_active ? 'Closed' : 'Open'} · ${item.members.length} checked in</p>${item.members.length ? `<ul class="attendance-list">${item.members.map(member => `<li><span>${esc(member.name)}</span><span>${esc(date(member.checked_in_at))}</span></li>`).join('')}</ul>` : '<p class="muted">No check-ins yet.</p>'}</section>`).join('') : '<p class="muted">No attendance sessions yet.</p>'}`;
      content.querySelector('#attendance-toggle').onclick = async event => {
        event.currentTarget.disabled = true; showMessage('');
        try { await rpc(active ? 'end_attendance' : 'start_attendance'); await refresh(); } catch (error) { showMessage(error.message, true); event.currentTarget.disabled = false; }
      };
      tick();
    } else {
      content.innerHTML = '';
    }
    renderCheckIn();
  }
  function renderCheckIn() {
    const status = state.open ? (state.checked_in ? 'checked-in' : 'open') : 'closed';
    if (status === checkInStatus) return;
    checkInStatus = status;
    if (isAdmin && status === 'closed') {
      checkIn.innerHTML = '';
      return;
    }

    const heading = status === 'closed' ? 'Attendance is closed' : isAdmin ? 'Your check-in' : 'Attendance is open';
    checkIn.innerHTML = `<section class="attendance-card"><h2>${heading}</h2>${
      status === 'closed' ? '<p>Wait for an admin to open attendance.</p>' :
      status === 'checked-in' ? '<p>You are checked in for this attendance session.</p>' :
      '<form id="attendance-form"><label for="attendance-code-input">6-digit code</label><input id="attendance-code-input" inputmode="numeric" autocomplete="off" pattern="[0-9]{6}" maxlength="6" required><button class="primary">Check in</button></form>'
    }</section>`;

    const form = checkIn.querySelector('form');
    if (!form) return;
    form.onsubmit = async event => {
      event.preventDefault();
      const button = form.querySelector('button');
      button.disabled = true;
      showMessage('');
      try {
        await rpc('check_in_attendance', { p_code: form.querySelector('input').value });
        await refresh();
        showMessage('You are checked in.');
        onCheckIn?.();
      } catch (error) {
        showMessage(error.message, true);
      } finally {
        button.disabled = false;
      }
    };
  }
  function tick() {
    if (!visible || !isAdmin || !state?.open) return;
    const left = Math.max(0, new Date(state.expires_at).getTime() - (Date.now() + offset));
    const countdown = content.querySelector('#attendance-countdown');
    const progress = content.querySelector('.attendance-progress span');
    if (countdown) countdown.textContent = left ? `New code in ${Math.ceil(left / 1000)} seconds` : 'Updating code…';
    if (progress) progress.style.width = `${left / 15000 * 100}%`;
    if (!left) refresh();
  }
  async function refresh() {
    if (disposed || !visible || reading) return;
    reading = true;
    try {
      const next = await rpc('read_attendance');
      if (disposed || !visible) return;
      if (next.server_time) offset = new Date(next.server_time).getTime() - Date.now();
      const changed = JSON.stringify(next) !== JSON.stringify(state);
      state = next;
      if (changed) render();
    } catch (error) { if (!disposed && visible) showMessage(error.message, true); }
    finally { reading = false; }
  }
  return {
    open() { visible = true; refresh(); reloadManagement?.(); timer ||= setInterval(() => { tick(); if (Date.now() % 3000 < 500) refresh(); }, 500); },
    close() { visible = false; clearInterval(timer); timer = null; },
    dispose() { disposed = true; visible = false; clearInterval(timer); }
  };
}
