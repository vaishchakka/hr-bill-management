const date = value => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const escape = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);

const columns = report => ['Member', 'Role', 'Attended', 'Missed', ...report.meetings.map(meeting => date(meeting.started_at))];
const cells = (member, meetings) => [
  member.name, member.role === 'admin' ? 'Admin' : 'Member', member.attended, member.missed,
  ...meetings.map(meeting => member.statuses[meeting.id] ?? '—')
];
const highlight = missed => missed >= 5 ? 'red' : missed >= 2 ? 'yellow' : 'normal';

export function attendanceWorkbook(report) {
  const cell = value => `<Cell><Data ss:Type="${typeof value === 'number' ? 'Number' : 'String'}">${escape(String(value).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, ''))}</Data></Cell>`;
  const rows = report.members.map(member =>
    `<Row ss:StyleID="${highlight(member.missed)}">${cells(member, report.meetings).map(cell).join('')}</Row>`
  ).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Styles>
  <Style ss:ID="normal"/>
  <Style ss:ID="header"><Font ss:Bold="1"/></Style>
  <Style ss:ID="yellow"><Interior ss:Color="#FFF0B3" ss:Pattern="Solid"/></Style>
  <Style ss:ID="red"><Interior ss:Color="#FFD8D8" ss:Pattern="Solid"/></Style>
</Styles>
<Worksheet ss:Name="Attendance"><Table>
<Column ss:Width="170"/><Column ss:Width="65" ss:Span="2"/>
${report.meetings.length ? `<Column ss:Width="140" ss:Span="${report.meetings.length - 1}"/>` : ''}
<Row ss:StyleID="header">${columns(report).map(cell).join('')}</Row>${rows}
</Table></Worksheet></Workbook>`;
}

export function mountAttendanceReport(root, readReport) {
  let request = 0;
  async function load() {
    const current = ++request;
    root.innerHTML = '<p role="status">Loading attendance report…</p>';
    try {
      const report = await readReport();
      if (current !== request) return;
      root.innerHTML = `<div class="attendance-heading"><h2>Member attendance</h2>
        <button type="button" class="secondary" data-download>Download spreadsheet</button></div>
        <p class="muted"><span class="attendance-yellow">2–4 missed</span> <span class="attendance-red">5+ missed</span></p>
        <p class="muted">The report covers completed meetings with attendance records. A dash means attendance was not tracked for that person.</p>
        ${report.members.length ? `<div class="attendance-report-scroll" tabindex="0" role="region" aria-label="Member attendance table">
          <table class="attendance-report"><thead><tr>${columns(report).map(value => `<th scope="col">${escape(value)}</th>`).join('')}</tr></thead>
          <tbody>${report.members.map(member => {
            const [name, ...values] = cells(member, report.meetings);
            return `<tr class="attendance-${highlight(member.missed)}"><th scope="row">${escape(name)}</th>${values.map(value => `<td>${escape(value)}</td>`).join('')}</tr>`;
          }).join('')}</tbody></table></div>` : '<p>No active members or admins found.</p>'}`;
      root.querySelector('[data-download]').onclick = () => {
        const url = URL.createObjectURL(new Blob([attendanceWorkbook(report)], { type: 'application/xml' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'meeting-attendance.xml';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      };
    } catch (error) {
      if (current !== request) return;
      root.innerHTML = '<p role="alert"></p><button type="button" class="secondary">Retry</button>';
      root.querySelector('[role="alert"]').textContent = error.message;
      root.querySelector('button').onclick = load;
    }
  }
  return load;
}
