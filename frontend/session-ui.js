import { watchSession } from './session-sync.js';
import { createSessionApi } from './session-api.js';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const placeholder = '<div class="placeholder-document" aria-label="Bill content placeholder"><span></span><span></span><span></span><span></span><span></span></div>';
export const sharepointLink = id => `https://gtvault.sharepoint.com/sites/SGAFiles/Lists/SGA%20Legislative%20Bills%20and%20Resolutions%2020262027/DispForm.aspx?ID=${encodeURIComponent(id)}`;
const documentBody = bill => bill.sharepoint_id ? `<div class="sharepoint-preview"><div class="sharepoint-preview-heading"><strong>SharePoint item</strong><a href="${sharepointLink(bill.sharepoint_id)}" target="_blank" rel="noopener noreferrer">Open in SharePoint ↗</a></div><p>If the preview doesn’t load, open the item in SharePoint. Refresh the preview to see recent edits.</p><iframe title="SharePoint item preview" src="${sharepointLink(bill.sharepoint_id)}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe><button type="button" class="secondary refresh-preview">Refresh preview</button></div>` : bill.body ? `<div class="body-copy">${esc(bill.body)}</div>` : placeholder;

const voteChoices = ['Yea', 'Nay', 'Abstain'];
const votingLabels = { open: 'Voting open', closed: 'Results pending', finalized: 'Results published' };
const nextAction = {
  presented: ['open', 'Open voting'],
  open: ['close', 'Close voting'],
  closed: ['publish', 'Publish results'],
};

function turnout(ballot) {
  if (!Number.isInteger(ballot?.quorum)) return '';
  const remaining = ballot.remaining === 0 ? 'Quorum reached'
    : `${ballot.remaining} more ${ballot.remaining === 1 ? 'vote' : 'votes'} needed for quorum`;
  const bar = ballot.quorum > 0 ? `<progress class="quorum-progress" aria-label="Progress toward voting quorum" value="${Math.min(ballot.voted, ballot.quorum)}" max="${ballot.quorum}"></progress>` : '';
  return `<p class="bill-turnout" role="status"><strong>${ballot.voted} of ${ballot.roster_size} voted</strong> · ${remaining} (${ballot.quorum} required)</p>${bar}`;
}

function tally(ballot) {
  if (!ballot?.results) return '';
  return `<dl class="bill-tally">${voteChoices.map(choice => `<div><dt>${choice}</dt><dd>${esc(ballot.results[choice] ?? 0)}</dd></div>`).join('')}</dl>`;
}

function memberScreen(session, current, attendanceRequired) {
  if (attendanceRequired) return `<div class="waiting"><h2>Check in to join the House session</h2>
    <p>Enter the code displayed at the meeting in Attendance.</p>
    <button type="button" class="primary" id="session-check-in">Go to Attendance</button></div>`;
  if (!session) return '<div class="waiting"><h2>No active session</h2></div>';
  if (!current) return '<div class="waiting"><h2>Waiting for the next bill</h2></div>';
  return `<h2>${esc(current.title)}</h2><section id="voting-panel" class="member-ballot" aria-label="Voting"></section>${documentBody(current)}`;
}

function adminAgenda(bills, session, selected) {
  const bill = bills.find(item => item.id === selected);
  return `<div class="agenda-workspace">
    <nav class="agenda-list" aria-label="Session agenda">
      <h2>Agenda</h2>
      ${bills.map(item => {
        const current = item.id === session?.current_bill_id;
        const status = votingLabels[item.voting_status] ?? (current ? 'Presenting' : 'Ready to present');
        return `<button type="button" class="agenda-bill" data-bill="${esc(item.id)}"
          ${item.id === selected ? 'aria-current="true"' : ''}>
          <strong>${esc(item.title)}</strong><span>${esc(status)}${current && item.voting_status ? ' · On screen' : ''}</span>
        </button>`;
      }).join('') || '<p>No bills in this agenda yet.</p>'}
    </nav>
    <section class="agenda-detail" aria-label="Selected bill">
      ${bill ? `<h2>${esc(bill.title)}</h2><div id="voting-panel"></div>${documentBody(bill)}`
        : '<p>Select a bill from the agenda to preview it.</p>'}
    </section>
  </div>`;
}

export function mountSessionUI(client, main, { projector = false, onAttendance } = {}) {
  const api = createSessionApi(client);
  const url = new URL(location.href);
  const incoming = projector ? null : url.searchParams.get('bills');
  let importSession = url.searchParams.get('agendaSession');
  let pendingBills = [];
  let importError = '';
  if (incoming !== null) {
    try {
      const parsed = JSON.parse(incoming);
      if (!Array.isArray(parsed) || !parsed.length || parsed.length > 50) throw new Error();
      const seen = new Set();
      for (const item of parsed) {
        const id = String(item.ID ?? '');
        const title = typeof item.Title === 'string' ? item.Title.trim() : '';
        if (!/^[1-9][0-9]{0,14}$/.test(id) || !title || title.length > 250 || seen.has(id)) throw new Error();
        seen.add(id); pendingBills.push({ id, title });
      }
    } catch { pendingBills = []; importError = 'We could not read the selected bills. Please return to the picker and try again.'; }
    url.searchParams.delete('bills'); url.searchParams.delete('agendaSession'); history.replaceState(null, '', url);
  }
  if (!projector && url.searchParams.has('billIds')) {
    importError = 'The picker is using an older version. Update its button formula, then select the bills again.';
    url.searchParams.delete('billIds'); history.replaceState(null, '', url);
  }
  const pendingKey = 'house-pending-import';
  if (incoming !== null && pendingBills.length) sessionStorage.setItem(pendingKey, JSON.stringify({ bills: pendingBills, target: importSession }));
  if (!projector && incoming === null && !importError) { try { const saved = JSON.parse(sessionStorage.getItem(pendingKey)); if (saved && Array.isArray(saved.bills)) { pendingBills = saved.bills; importSession = saved.target; } } catch { sessionStorage.removeItem(pendingKey); } }
  let preview = false;
  let disposed = false, state, busy = false, reading = false, last = '', lastBallot = '', selected = null, confirmTarget = false, syncStatus = 'Connecting live updates…', needsRefresh = false;
  main.innerHTML = '<h1>House session</h1><p>Loading session…</p>';
  const message = (text, isError = false) => {
    const el = main.querySelector('#session-message');
    if (el) { el.textContent = text; el.setAttribute('role', isError ? 'alert' : 'status'); }
  };
  function buttonsDisabled(value) {
    main.querySelectorAll('[data-command]').forEach(el => {
      const kind = el.dataset.command;
      el.disabled = value || (kind === 'toggle' && !state?.session && pendingBills.length > 0) || (kind === 'present' && !state?.session) ||
        (kind === 'hide' && (!state?.session || state.session.current_bill_id !== selected)) ||
        (kind === 'vote' && (preview || state?.ballot?.status !== 'open'));
    });
  }
  async function read(force = false) {
    if (disposed || reading || (busy && !force)) return;
    reading = true;
    try {
      const snapshot = await api.read();
      // Agenda changes should never reload the bill already on the projector.
      const data = projector ? {
        role: snapshot.role,
        session: snapshot.session,
        ballot: snapshot.ballot,
        bills: snapshot.bills.filter(bill => bill.id === snapshot.session?.current_bill_id),
      } : snapshot;
      if (disposed) return;
      state = data;
      const layout = JSON.stringify({ ...data, ballot: data.ballot?.status });
      if (layout !== last) {
        last = layout;
        render();
      } else {
        renderVoting();
      }
    } catch (error) {
      if (disposed) return;
      // Never retain stale data or actionable controls after access/read failure.
      last = '';
      state = null;
      main.innerHTML = '<h1>Session unavailable</h1><p id="session-message" role="alert"></p><button id="retry-session" class="secondary">Retry</button>';
      message(error.message, true);
      main.querySelector('#retry-session').onclick = () => read();
    } finally {
      reading = false;
      if (!disposed) buttonsDisabled(busy);
    }
  }
  async function command(action, successMessage = 'Saved', adminOnly = true) {
    if (disposed || busy || reading || !state || (adminOnly && state.role !== 'admin') || projector || preview) return;
    busy = true;
    buttonsDisabled(true);
    message('Saving…');
    try {
      await action();
      if (disposed) return;
      await read(true);
      if (!disposed && state) message(successMessage);
    } catch (error) {
      if (!disposed) message(error.message, true);
    } finally {
      busy = false;
      if (!disposed) {
        buttonsDisabled(reading);
        if (needsRefresh) { needsRefresh = false; void refresh(); }
      }
    }
  }
  function renderVoting() {
    const panel = main.querySelector('#voting-panel');
    if (!panel) return;
    const { session, ballot, role, bills } = state;
    const current = session?.current_bill_id;
    const admin = role === 'admin' && !preview && !projector;
    const progress = turnout((admin ? current === selected : ballot?.progress_shared) ? ballot : null);
    const visibleResults = admin || ballot?.results_shared;
    const signature = JSON.stringify([ballot?.status, !preview && !projector ? ballot?.my_vote : null, visibleResults ? ballot?.results : null, ballot?.progress_shared, ballot?.results_shared]);
    if (signature === lastBallot) {
      const live = panel.querySelector('[data-turnout]');
      if (live && live.dataset.progress !== progress) {
        live.dataset.progress = progress;
        live.innerHTML = progress;
      }
      return;
    }
    lastBallot = signature;
    if (admin) {
      const onScreen = current === selected;
      const selectedBallot = onScreen ? ballot : null;
      const stage = selectedBallot?.status ?? 'presented';
      const action = onScreen ? nextAction[stage] : ['present', 'Present bill'];
      const bill = bills.find(item => item.id === selected);
      const status = onScreen ? votingLabels[stage] ?? 'Presenting'
        : votingLabels[bill?.voting_status] ?? 'Ready to present';
      const moreOpen = panel.querySelector('details')?.open;
      panel.innerHTML = `<div class="bill-toolbar">
        <span class="pill">${esc(status)}</span>
        <div class="bill-toolbar-actions">
          ${action ? `<button class="primary" data-command="${action[0]}">${action[1]}</button>` : ''}
          ${onScreen ? `<details class="bill-more" ${moreOpen ? 'open' : ''}>
            <summary class="secondary">More</summary>
            <div class="bill-more-menu">
            ${selectedBallot ? `<button type="button" class="secondary" data-visibility="${selectedBallot.progress_shared ? 'hide_progress' : 'share_progress'}">${selectedBallot.progress_shared ? 'Hide turnout progress' : 'Share turnout progress'}</button>` : ''}
            ${stage === 'finalized' ? `<button type="button" class="secondary" data-visibility="${selectedBallot.results_shared ? 'hide_results' : 'show_results'}">${selectedBallot.results_shared ? 'Hide results' : 'Show results'}</button>` : ''}
            <button class="secondary" data-command="hide">Hide bill</button>
            </div>
          </details>` : ''}
        </div>
      </div><div data-turnout>${progress}</div>${tally(selectedBallot)}`;
      const primary = action && panel.querySelector('.primary');
      if (primary) primary.onclick = () => {
        if (!session) return;
        const [type] = action;
        if (type === 'present') {
          if (ballot?.status === 'open' && !window.confirm('Present this bill and close the current vote?')) return;
          void command(() => api.present(session.id, selected), 'Bill presented.');
        } else {
          const remaining = state.ballot?.remaining;
          if (type === 'close' && remaining > 0 && !window.confirm(
            `Quorum needs ${remaining} more ${remaining === 1 ? 'vote' : 'votes'}. Close voting now?`
          )) return;
          void command(() => api.manageVoting(session.id, selected, type));
        }
      };
      panel.querySelectorAll('[data-visibility]').forEach(button => {
        button.onclick = () => void command(() => api.manageVoting(session.id, selected, button.dataset.visibility));
      });
      const hide = panel.querySelector('[data-command="hide"]');
      if (hide) hide.onclick = () => {
        if (ballot?.status === 'open' && !window.confirm('Hide this bill and close voting?')) return;
        void command(() => api.hide(session.id), 'Bill hidden.');
      };
      panel.querySelector('[data-turnout]').dataset.progress = progress;
      return;
    }

    const stage = ballot?.status;
    const myVote = preview || projector ? null : ballot?.my_vote;
    const focused = panel.contains(document.activeElement) ? document.activeElement.dataset.choice : null;
    const label = stage === 'finalized' && !visibleResults ? 'Voting closed'
      : votingLabels[stage] ?? 'Voting hasn’t opened yet';
    panel.innerHTML = `<strong class="pill">${esc(label)}</strong>
      <div data-turnout>${progress}</div>${visibleResults ? tally(ballot) : ''}
      ${projector ? '' : `<div class="vote-options">${voteChoices.map(choice =>
        `<button class="vote-btn ${myVote === choice ? 'chosen' : ''}" type="button" data-command="vote"
          data-choice="${choice}" aria-pressed="${myVote === choice}" ${stage !== 'open' || preview ? 'disabled' : ''}>${choice}</button>`
      ).join('')}</div>`}
      ${myVote ? `<p class="vote-receipt">Vote recorded · <strong>${esc(myVote)}</strong></p>` : ''}`;
    panel.querySelector('[data-turnout]').dataset.progress = progress;
    panel.querySelectorAll('[data-choice]').forEach(button => {
      button.onclick = () => {
        if (stage === 'open' && !preview) void command(() => api.vote(session.id, current, button.dataset.choice), 'Vote recorded.', false);
      };
      if (button.dataset.choice === focused) button.focus();
    });
  }
  function render() {
    if (!state || disposed) return;
    const { session, bills, role } = state;
    const canAdmin = role === 'admin';
    if (projector && !canAdmin) {
      main.innerHTML = '<h1>Projector view unavailable</h1><p>Administrator access is required.</p>';
      return;
    }
    const admin = canAdmin && !preview && !projector;
    const current = bills.find(b => b.id === session?.current_bill_id);
    const previewControls = canAdmin && !projector ? `<div class="presentation-actions">
      <button class="secondary" type="button" id="toggle-member-preview">${preview ? 'Back to admin' : 'Preview member view'}</button>
      <a class="secondary" href="?view=projector" target="_blank" rel="noopener">Open projector view <span aria-hidden="true">↗</span></a>
    </div>` : '';
    if (admin && !bills.some(bill => bill.id === selected)) selected = current?.id ?? bills[0]?.id ?? null;
    if (!projector) document.querySelector('#crumb').textContent = admin ? 'Admin workspace' : canAdmin ? 'Member preview' : 'Member view';
    main.innerHTML = `<div class="heading"><div><h1>${admin ? 'Manage session' : canAdmin && preview ? 'Member preview' : 'House session'}</h1></div>${previewControls}${admin ? (state.agenda_target ? `<a class="secondary" href="https://apps.powerapps.com/play/e/4500db98-4599-e1b0-a3dd-5a7aaa19c819/a/c49a6dd8-730c-4e96-be86-e9e0ea5feca6?tenantId=482198bb-ae7b-4b25-8b7a-6d7f32faa083&amp;agendaSession=${encodeURIComponent(state.agenda_target)}">Import bills</a>` : '<button class="secondary" disabled>Import bills</button>') : ''}</div><p id="session-message" role="status"></p>${admin && (pendingBills.length || importError) ? `<section class="import-review" aria-label="Review selected bills"><h2>Review selected bills</h2>${importError ? `<p role="alert">${esc(importError)}</p>` : `<p>These ${pendingBills.length === 1 ? 'bill is' : pendingBills.length + ' bills are'} ready to add. Titles are saved as they appear now; open SharePoint for the latest version.</p><ul>${pendingBills.map(b => `<li><strong>${esc(b.title)}</strong><a href="${sharepointLink(b.id)}" target="_blank" rel="noopener noreferrer">Open in SharePoint ↗</a></li>`).join('')}</ul>${confirmTarget ? `<p role="alert">The picker didn’t return the current agenda. You can add these bills to the ${session ? "active session" : "draft agenda"} shown here.</p>` : ""}<div class="import-actions"><button class="primary" data-command="import">${confirmTarget ? "Add to this agenda" : "Add to agenda"}</button><button class="secondary" data-command="cancel-import">Cancel</button></div>`}</section>` : ''}${admin ? `<section id="session-controls"><div><strong>${session ? 'Session active' : 'Preparing agenda'}</strong><p>${current ? 'Presenting: '+esc(current.title) : session ? (bills.length ? 'Select a bill to present.' : 'Import bills to add them to this session.') : pendingBills.length ? 'Add or cancel the selected bills above before starting.' : 'Import bills now, then start the session when ready.'}</p></div><button class="${session ? 'secondary' : 'primary'}" data-command="toggle">${session ? 'End session' : 'Start session'}</button></section>${session && bills.length > 0 ? adminAgenda(bills, session, selected) : ''}` : `<section id="presenter">${memberScreen(session, current, state.attendance_required)}</section>`}${projector ? '' : `<p class="demo">${esc(syncStatus)}</p>`}`;
    lastBallot = '';
    renderVoting();
    const checkInButton = main.querySelector('#session-check-in');
    if (checkInButton) checkInButton.onclick = onAttendance;
    const previewButton = main.querySelector('#toggle-member-preview');
    if (previewButton) previewButton.onclick = () => {
      preview = !preview;
      render();
      main.querySelector('#toggle-member-preview').focus();
    };
    main.querySelector('.refresh-preview')?.addEventListener('click', () => { const frame = main.querySelector('iframe'); frame.src = frame.src; });
    if (admin) {
      const importButton = main.querySelector('[data-command="import"]');
      if (importButton) importButton.onclick = () => { if (!importSession || importSession !== state.agenda_target) { importSession = state.agenda_target; confirmTarget = true; render(); return; } command(async () => { await api.importSharePoint(importSession, pendingBills); pendingBills = []; sessionStorage.removeItem(pendingKey); }, 'Bills added to the agenda.'); };
      const cancelImport = main.querySelector('[data-command="cancel-import"]');
      if (cancelImport) cancelImport.onclick = () => { pendingBills = []; sessionStorage.removeItem(pendingKey); render(); };
      const sessionId = session?.id;
      main.querySelector('[data-command="toggle"]').onclick = () => {
        if (state.ballot?.status === 'open' && !window.confirm('End this session and close voting?')) return;
        void command(() => sessionId ? api.end(sessionId) : api.start());
      };
      main.querySelectorAll('[data-bill]').forEach(button => {
        button.onclick = () => {
          if (busy || selected === button.dataset.bill) return;
          selected = button.dataset.bill;
          render();
          main.querySelector('[data-bill][aria-current="true"]')?.focus();
        };
      });
    }
    buttonsDisabled(busy || reading);
  }
  async function refresh() {
    if (disposed || document.hidden) return;
    if (busy || reading) { needsRefresh = true; return; }
    await read();
    if (needsRefresh && !disposed && !busy && !reading) {
      needsRefresh = false;
      await read();
    }
  }
  const sync = watchSession(client, {
    refresh,
    status(text) {
      syncStatus = text;
      const footer = main.querySelector('.demo');
      if (footer) footer.textContent = text;
    },
  });
  const onVisible = () => { if (!document.hidden) void sync.refresh(); };
  document.addEventListener('visibilitychange', onVisible);
  return {
    refresh: sync.refresh,
    dispose() {
      disposed = true;
      sync.dispose();
      document.removeEventListener('visibilitychange', onVisible);
    },
  };
}
