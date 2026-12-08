// Payslip card with a formula behind every line (explainability, Module 04 / STARS).
import { EWA_NAME } from './config.js';
import { h, peso, fmtDate } from './ui.js';

export function payslipCard(it, period) {
  const b = it.breakdown || {};
  const line = (label, amount, formula, cls = '') => h('details', { class: `line ${cls}` },
    h('summary', {}, h('span', {}, label), h('strong', {}, amount)), formula ? h('p', { class: 'formula' }, formula) : null);
  const stat = Number(it.sss) + Number(it.philhealth) + Number(it.pagibig) + Number(it.wht);
  return h('section', { class: 'card payslip' },
    h('div', { class: 'payslip-head' },
      h('div', {}, h('h3', {}, period ? `${fmtDate(period.start_date, { month: 'short', day: 'numeric' })}–${fmtDate(period.end_date, { month: 'short', day: 'numeric', year: 'numeric' })}` : 'Cutoff'),
        h('small', {}, period?.status === 'paid' ? 'Paid' : period ? 'Locked, awaiting payout' : 'Payslip preview')),
      h('div', { class: 'net' }, h('small', {}, 'Net pay'), peso(it.net))),
    line(`Basic (${it.days_worked} days)`, peso(it.basic), b.basic),
    line(`Late (${it.late_min} min)`, '− ' + peso(it.late_ded), b.late),
    line(`Overtime (${it.ot_min} min approved)`, '+ ' + peso(it.ot_pay), b.ot),
    line('Gross', peso(it.gross), null, 'sub'),
    line('SSS', '− ' + peso(it.sss), b.sss),
    line('PhilHealth', '− ' + peso(it.philhealth), b.philhealth),
    line('Pag-IBIG', '− ' + peso(it.pagibig), b.pagibig),
    line('Withholding tax', '− ' + peso(it.wht), b.wht),
    line(`${EWA_NAME} recovered`, '− ' + peso(it.ewa_recovered), b.ewa),
    line('Net pay', peso(it.net), b.net, 'total'),
    h('p', { class: 'fine' }, `Statutory deductions ${peso(stat)}. Tap any line to see the formula. `,
      'Contributions use a monthly basis of ', b.monthly_basis || '—', ', split across the two cutoffs of the month. Questions? Ask your employer or Profile → Help.'));
}
