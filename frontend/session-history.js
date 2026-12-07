import { sharepointLink } from './session-ui.js';

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'short' });

export function mountSessionHistory(client, root) {
  root.innerHTML = '<h1>Previous Sessions</h1><div data-history></div>';
  const list = root.querySelector('[data-history]');

  async function load(content, args, render, emptyLabel) {
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    message.textContent = 'Loading…';
    content.replaceChildren(message);
    try {
      const { data, error } = await client.rpc('read_previous_house_sessions', args);
      if (error) throw error;
      if (data.length) content.replaceChildren(...data.map(render));
      else message.textContent = emptyLabel;
    } catch (error) {
      message.setAttribute('role', 'alert');
      message.textContent = error.message || 'Unable to load session history.';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'secondary';
      retry.textContent = 'Retry';
      retry.onclick = () => void load(content, args, render, emptyLabel);
      content.append(retry);
    }
  }

  function renderBill(bill) {
    const detail = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = bill.title;
    detail.append(summary);
    if (bill.body || !bill.sharepoint_id) {
      const body = document.createElement('p');
      body.className = 'body-copy';
      body.textContent = bill.body || 'No bill document is available.';
      detail.append(body);
    }
    if (bill.sharepoint_id) {
      const link = document.createElement('a');
      link.href = sharepointLink(bill.sharepoint_id);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Open in SharePoint';
      detail.append(link);
    }
    return detail;
  }

  function renderSession(session) {
    const detail = document.createElement('details');
    detail.className = 'attendance-card previous-session';
    const summary = document.createElement('summary');
    summary.textContent = `${date.format(new Date(session.created_at))} · ${session.bill_count} ${session.bill_count === 1 ? 'bill' : 'bills'}`;
    const bills = document.createElement('div');
    detail.append(summary, bills);
    detail.addEventListener('toggle', () => {
      if (detail.open && !bills.hasChildNodes()) {
        void load(bills, { p_session_id: session.id }, renderBill, 'There were no bills on this agenda.');
      }
    });
    return detail;
  }

  return () => {
    const content = document.createElement('div');
    list.replaceChildren(content);
    return load(content, undefined, renderSession, 'No previous sessions yet.');
  };
}
