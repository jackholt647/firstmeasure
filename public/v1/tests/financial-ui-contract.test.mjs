import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const appUrl = new URL('../../libraries/apps/financials/app.js', import.meta.url);
const manifestUrl = new URL('../../libraries/apps/firstmate-apps-manifest.js', import.meta.url);
const moneyUrl = new URL('../../libraries/apps/money/project.js', import.meta.url);
const crewUrl = new URL('../../libraries/apps/crew/app.js', import.meta.url);
const crewReceiptsUrl = new URL('../../libraries/apps/crew/receipts.js', import.meta.url);
const receiptsUrl = new URL('../../libraries/apps/receipts/app.js', import.meta.url);
const paymentsApiUrl = new URL('../../libraries/payments-api/payments-api.js', import.meta.url);
const financialsApiUrl = new URL('../../libraries/financials-api/financials-api.js', import.meta.url);
const paymentsSetupUrl = new URL('../../libraries/payments-setup/payments-setup.js', import.meta.url);

test('global financials registers as a routed portal app', async () => {
  const [app, manifest] = await Promise.all([
    readFile(appUrl, 'utf8'),
    readFile(manifestUrl, 'utf8')
  ]);
  assert.match(app, /id:'portal\.financials'/);
  assert.match(app, /registerHandler\?\.\(`financials-route:/);
  assert.match(manifest, /financialView:\s*\{\s*default:'projects',\s*history:'push'/);
  assert.match(manifest, /financialGrain:\s*\{\s*default:'month',\s*history:'replace'/);
  assert.match(manifest, /financialDate:\s*\{\s*history:'replace'/);
});

test('financials uses the portal navigation owner and aggregate financial read API', async () => {
  const [app, client, manifest] = await Promise.all([
    readFile(appUrl, 'utf8'),
    readFile(financialsApiUrl, 'utf8'),
    readFile(manifestUrl, 'utf8')
  ]);
  assert.doesNotMatch(app, /history\.(?:pushState|replaceState)\s*\(/);
  assert.match(app, /Portal\?\.navigation\?\.push/);
  assert.match(app, /history === 'push' \? 'push' : 'replace'/);
  assert.match(app, /FinancialsAPI\.projects/);
  assert.match(app, /FinancialsAPI\.cashFlow/);
  assert.match(app, /data-fn-action="load-more"/);
  assert.doesNotMatch(app, /PaymentsAPI\?\.projects\?\.summary/);
  assert.match(client, /orgPath\(orgId, '\/projects'\)/);
  assert.match(client, /orgPath\(orgId, '\/cash-flow'\)/);
  assert.match(manifest, /financials-api\/financials-api\.js/);
  assert.match(app, /Material payment/);
  assert.match(app, /clearing-hours/);
});

test('cash-flow chart separates available, expected, and safe-to-spend cash', async () => {
  const app = await readFile(appUrl, 'utf8');
  assert.match(app, /fn-line available/);
  assert.match(app, /fn-line expected/);
  assert.match(app, /fn-line safe/);
  assert.match(app, /Undated exposure reserved/);
  assert.match(app, /datedExposureCents/);
  assert.match(app, /undatedExposureCents/);
  assert.match(app, /opening-balance-cents/);
  assert.match(app, /data-fn-node/);
  assert.match(app, /tabindex=\"0\"/);
});

test('cash flow is actual up to a Today line and projected after it, and says what the projection is based on (GP-551)', async () => {
  const app = await readFile(appUrl, 'utf8');
  // The person's own date goes to the server, which marks each day actual, today or projected.
  assert.match(app, /today:dateKey\(new Date\(\)\)/);
  assert.match(app, /phase:clean\(item\.phase\)/);
  // Cash in the bank is drawn up to today; projected cash and safe to spend from today on, over a shaded zone.
  assert.match(app, /function cashTimeline\(series\)/);
  assert.match(app, /path\('available', actualIndexes\)/);
  assert.match(app, /path\('safe', projectedIndexes\)/);
  assert.match(app, /class="fn-today-line"/);
  assert.match(app, /class="fn-projected-zone"/);
  // The list has a Today divider, rows say Cleared / Overdue / Scheduled ..., and the card says what dates it uses.
  assert.match(app, /data-fn-tx-divider/);
  assert.match(app, /overdue:\{ label:/);
  assert.match(app, /class="fn-cash-basis"/);
  assert.match(app, /payment_schedule:\{ label:/);
  assert.match(app, /payroll_schedule:\{ label:/);
  // The tiles read the figures as of today, not the last day of the period.
  assert.match(app, /totals\.period_phase/);
  assert.match(app, /totals\.projected_in_cents/);
});

test('chart points have a hover area wider than the dot, and Payouts cards never clip their rows (GP-534)', async () => {
  const app = await readFile(appUrl, 'utf8');
  // Each point is a group: a transparent hit circle (at least 9 units) around the visible dot.
  assert.match(app, /<g class="fn-point" tabindex="0" data-fn-node=[^`]*<circle class="fn-hit"[^`]*r="\$\{hitRadius\}"[^`]*<circle class="fn-node/);
  assert.match(app, /const hitRadius = Math\.max\(9,/);
  assert.match(app, /\.fn-hit\{fill:transparent;pointer-events:all\}/);
  // A card in the scrolling content keeps its height instead of shrinking and hiding rows.
  assert.match(app, /\.fn-content>\.fn-card,[^{]*\{flex-shrink:0\}/);
  // The Payment column is the method only (the amount says which way); older payments name their year.
  assert.doesNotMatch(app, /<td><span class="fn-tx-icon/);
  assert.match(app, /<td>\$\{esc\(paymentDateLabel\(at\)\)\}<\/td>/);
  // Buttons and links follow the organization's primary colour.
  assert.match(app, /\.fn-btn\.primary\{background:var\(--primary/);
  assert.match(app, /\.fn-link\{[^}]*color:var\(--primary-readable/);
});

test('cash-flow transactions cross-highlight the chart', async () => {
  const app = await readFile(appUrl, 'utf8');
  assert.match(app, /fn-transaction-list/);
  assert.match(app, /data-fn-transaction=/);
  assert.match(app, /data-fn-transaction-ids=/);
  assert.match(app, /highlightTransactions/);
  assert.match(app, /showTransactionDetail/);
});

test('cash-flow workspace fills available height and node tooltips escape chart clipping', async () => {
  const app = await readFile(appUrl, 'utf8');
  assert.match(app, /\.fn-content\.fn-content-cash\{overflow:hidden\}/);
  assert.match(app, /\.fn-cash-workspace\{position:relative;flex:1;/);
  assert.match(app, /\.fn-transaction-rail\{min-height:0;height:auto;/);
  assert.match(app, /\.fn-chart-card\{min-width:0;min-height:0;display:flex;/);
  assert.match(app, /\.fn-tooltip\{position:fixed;z-index:2147483640;/);
  assert.match(app, /<div class="fn-tooltip" data-fn-tooltip role="tooltip"><\/div><div class="fn-tx-popover"/);
  assert.match(app, /root\.querySelector\('\[data-fn-tooltip\]'\)/);
  assert.match(app, /window\.innerWidth - tooltipRect\.width/);
  assert.match(app, /window\.innerHeight - tooltipRect\.height/);
});

test('optional source failures stay diagnostic-only', async () => {
  const app = await readFile(appUrl, 'utf8');
  assert.match(app, /console\.warn\('\[Financials\] Optional source skipped'/);
  assert.doesNotMatch(app, /state\.warnings/);
  assert.doesNotMatch(app, /fn-notice/);
});

test('field and sales earnings are the shared My pay view, a project tab showing that job only', async () => {
  const crew = await readFile(crewUrl, 'utf8');
  const sales = await readFile(new URL('../../libraries/apps/sales/app.js', import.meta.url), 'utf8');
  const myPay = await readFile(new URL('../../libraries/apps/payroll/my-pay.js', import.meta.url), 'utf8');
  assert.match(crew, /window\.FirstMateMyPay\.mount\(root, \{ orgId:orgId\(context\), projected:context\.params\?\.projected_enabled === true/);
  assert.match(crew, /mountMyPay\(projectMountRoot\(context, 'payouts'\), context, \{ projectId:projectId\(context\) \}\)/);
  assert.match(sales, /window\.FirstMateMyPay\.mount\(root, \{ orgId:orgId\(context\), presentation:'commissions'/);
  // Commissions by earning kind, never by matching a word; one "Projected", the rule forecast.
  assert.doesNotMatch(sales, /includes\('commission'\)/);
  assert.match(myPay, /\['commission', 'clawback'\]\.includes\(clean\(entry\.kind\)\)/);
  assert.match(myPay, /t\('held_for_review', 'Held for review'\)/);
  assert.doesNotMatch(crew + sales, /totals\.projected_cents/);
});

test('receipt intake supports mixed-file parallel batches across Money and Crew', async () => {
  const [money, crew, crewReceipts, paymentsApi] = await Promise.all([
    readFile(moneyUrl, 'utf8'),
    readFile(crewUrl, 'utf8'),
    readFile(crewReceiptsUrl, 'utf8'),
    readFile(paymentsApiUrl, 'utf8')
  ]);
  assert.match(paymentsApi, /async function runReceiptBatch/);
  assert.match(paymentsApi, /Promise\.all\(Array\.from\(\{ length:concurrency \}/);
  assert.match(paymentsApi, /receipt_batch_index:item\.index/);
  assert.match(paymentsApi, /uploadBatchFor\(orgId, files/);
  assert.match(money, /data-money-receipt-input multiple/);
  assert.match(money, /uploadBatch\(requestedOrgId, requestedProjectId, files/);
  assert.match(money, /Match uploaded receipts/);
  assert.match(money, /Suggested match:/);
  assert.match(crewReceipts, /data-file-input/);
  assert.match(crewReceipts, /multiple accept="\$\{RECEIPT_ACCEPT\}"/);
  assert.match(crewReceipts, /uploadBatchFor\(orgId\(context\), files/);
  assert.match(crew, /receiptBatchHtml\(receiptBatchItems, \{ review:true \}\)/);
});

test('receipt review offers the organization\'s expense categories beside the project\'s expense lists (GP-108)', async () => {
  const money = await readFile(moneyUrl, 'utf8');
  // A fresh project has no projected lists; the categories from Settings are still somewhere to file a receipt.
  assert.match(money, /function receiptReviewHtml\(\)[\s\S]*\.\.\.categoryTargets\(\)\.filter\(\(target\) => !target\?\.hidden \|\| selected\.has\(target\.target_key\)\)/);
  assert.match(money, /function categoryTargets\(\)\{\s*return Array\.isArray\(expenseData\(\)\.category_targets\)/);
  // Receipts filed under a category show under that category in the ledger filter.
  assert.match(money, /row\.kind === 'receipt' && \(row\.categories \|\| \[\]\)\.includes\(filter\.slice\(4\)\)/);
});

test('receipt intake exposes gated reimbursement choices and an office settlement queue', async () => {
  const [crew, receipts, paymentsApi] = await Promise.all([
    readFile(crewReceiptsUrl, 'utf8'),
    readFile(receiptsUrl, 'utf8'),
    readFile(paymentsApiUrl, 'utf8')
  ]);
  assert.match(crew, /can_request_reimbursement/);
  assert.match(crew, /data-crr-fund="company_card"[\s\S]*data-crr-fund="personal"/);
  assert.match(crew, /company_card/);
  assert.match(crew, /PaymentsAPI\.reimbursements\.submit/);
  assert.match(receipts, /Employee reimbursements/);
  assert.match(receipts, /Approve for payroll/);
  assert.match(receipts, /Approve off-cycle/);
  assert.match(receipts, /data-reimbursement-action="mark_paid"/);
  assert.match(paymentsApi, /reimbursement-request/);
});

test('Take a Payment leads to payment setup when the organization cannot take payments (FM-577)', async () => {
  const money = await readFile(moneyUrl, 'utf8');
  // Not ready: the form gets setup actions instead of a bare "not set up" notice.
  assert.match(money, /\.\.\.paymentNotReadyOptions\(config\)/);
  assert.match(money, /\['online_processing_off', 'no_merchant_account'\]\.includes\(reason\)/);
  assert.match(money, /notReadyActions: setUp \? \[\{ label: [^\]]*"Set up payments"[^\]]*onClick: startPaymentSetup \}, record\] : \[record\]/);
  // Setup is the Money app setup in the portal holding the project window, and only for whoever can run it.
  assert.match(money, /host\.Portal\.appSetup\.run\('platform\.money'\)/);
  assert.match(money, /hasPerm[^;]*\('manage_company_settings'\)/);
  // A not-ready answer is asked again on the next open, so finishing setup shows at once.
  assert.match(money, /modal\.type === 'take_payment' && state\.paymentIntakeConfig\?\.config\?\.ready !== true\) state\.paymentIntakeConfig = null/);
});

test('Generate invoice is the invoice workflow with its preview, and money dialogs are bottom trays on a phone (GP-4, GP-104)', async () => {
  const money = await readFile(moneyUrl, 'utf8');
  // The same workflow as an invoice made in Docs (wfl_invoice over tpl_invoice_default, from payments' invoices/draft,
  // never saved), in a wide modal, its preview pinned beside the one step; the dialog's own buttons generate it.
  assert.match(money, /\/invoices\/draft`/);
  assert.match(money, /invoiceDraft\(flow, \{ start:true \}\)/);
  assert.match(money, /footer:false,/);
  assert.match(money, /preview:\{ pinned:true, collapsible:true, resolve:\(\) => resolveInvoiceFlow\(flow\) \}/);
  assert.match(money, /size:'mn-invoice-modal'/);
  assert.match(money, /\.mn-modal\.mn-invoice-modal\{width:min\(1180px,100%\)/);
  assert.match(money, /if \(state\.invoiceFlow && \(state\.modal\?\.type !== 'invoice'[^\n]*discardInvoiceFlow\(\);/);
  // Its fields reach the invoice this tab makes: sales tax on the other charges, as the document taxes them.
  assert.match(money, /tax_base:'charges',/);
  assert.match(money, /render_paid_in_full:params\.render_paid_in_full === true,/);
  // The total stays in view in the footer, kept current with the preview.
  assert.match(money, /data-money-invoice-foot-total/);
  assert.match(money, /querySelectorAll\('\[data-money-invoice-foot-total\]'\)\.forEach/);
  // Phone: dialogs rise from the bottom edge to edge, and both the invoice and its email step drag or tap away.
  assert.match(money, /@container money \(max-width:640px\)\{[\s\S]*\.mn-modal-shade\{padding:0;align-items:flex-end;backdrop-filter:none\}[\s\S]*border-radius:18px 18px 0 0/);
  assert.match(money, /function bindTray\(shade, close, options = \{\}\)/);
  assert.match(money, /const tray = bindTray\(layer\.querySelector\('\[data-money-modal-shade\]'\), closeModal,/);
  assert.match(money, /const tray = bindTray\(shade, \(\) => shade\?\.remove\(\), \{ opening:true \}\)/);
  // Dialogs that must not close from outside (receipt review, a payment in progress) stay put.
  assert.match(money, /dismissible:\(\) => !state\.receiptBatch && !state\.receiptReview && !\(state\.modal\?\.type === 'take_payment' && moneyMutationBusy\(\)\)/);
});

test('on a phone the Finance actions and Reports are one + menu beside Settings; a desktop keeps its buttons (GP-2)', async () => {
  const money = await readFile(moneyUrl, 'utf8');
  // Desktop: the buttons stay, each marked desktop-only; the + sits between Reports and Settings and is hidden.
  for (const button of ['data-money-take-payment', 'data-money-upload-receipt', 'data-money-open-modal="invoice"', 'data-money-open-modal="reports"']) {
    assert.match(money, new RegExp(`class="mn-btn [^"]*mn-desk-only"[^>]*${button.replace(/[\[\]"]/g, '\\$&')}`), button);
  }
  assert.match(money, /data-money-open-modal="reports"[^\n]*\n\s*<button type="button" class="mn-btn primary icon mn-add-menu" data-money-open-modal="add_menu"[^\n]*\n\s*\$\{manage \? `<button type="button" class="mn-btn icon" data-money-open-modal="settings"/);
  assert.match(money, /\.mn-tools \.mn-add-menu\{display:none\}/);
  // Phone (the tab no wider than 640 px): the desktop-only buttons go and the + shows.
  assert.match(money, /@container money \(max-width:640px\)\{[\s\S]*\.mn-tools \.mn-desk-only\{display:none\}\s*\.mn-tools \.mn-add-menu\{display:inline-flex\}/);
  // The menu is a money tray open to everyone; Reports for all, the rest only for those who manage money.
  assert.match(money, /add_menu:addMenuModalHtml/);
  assert.doesNotMatch(money, /const manageOnly = \[[^\]]*'add_menu'/);
  assert.match(money, /\$\{manage \? item\('take_payment'[\s\S]*\$\{manage \? item\('upload_receipts'[\s\S]*\$\{manage \? item\('invoice'[\s\S]*\$\{item\('reports'/);
  // A choice closes the menu first, so its dialog rises as a fresh tray; receipts open the file picker in the same tap.
  assert.match(money, /function runAddAction\(action\)\{\s*closeModal\(\);\s*if \(action === 'upload_receipts'\) \{[^}]*querySelector\('\[data-money-receipt-input\]'\)\?\.click\(\)/);
  assert.match(money, /querySelectorAll\('\[data-money-add-action\]'\)\.forEach\(\(button\) => button\.addEventListener\('click', \(event\) => \{[^}]*\}\s*runAddAction\(cleanText\(button\.dataset\.moneyAddAction\)\)/);
});

test('Take a Payment wears the Operations Setup pill while online payments are not set up, and it opens setup (GP-17)', async () => {
  const money = await readFile(moneyUrl, 'utf8');
  const setup = await readFile(paymentsSetupUrl, 'utf8');
  // Only on a definite not-set-up answer for this project's organization; paused or unavailable is not setup.
  assert.match(money, /function paymentsSetupPending\(\)\{[^}]*entry\.key === `\$\{orgId\(\)\}:\$\{projectId\(\)\}`[^}]*!!config && config\.ready !== true && \['online_processing_off', 'no_merchant_account', 'not_approved'\]\.includes/);
  // Desktop button and the phone + menu item both carry it, with the Operations badge's copy and colours.
  assert.match(money, /data-money-take-payment[^\n]*\$\{setupPending \? paymentsSetupPillHtml\(\) : ''\}<\/button>/);
  assert.match(money, /item\('take_payment',[^\n]*setupPending \? paymentsSetupPillHtml\(\) : ''\)/);
  assert.match(money, /<span class="mn-setup-pill" data-money-payments-setup>\$\{\(globalThis\.PlatformLanguage\?\.htmlText\("money","m_b06faf127e1505","Setup"\)/);
  assert.match(money, /\.mn-setup-pill\{[^}]*border:1px solid #f2ca72;border-radius:20px;background:#fff0cb;color:#794c00/);
  // The pill opens payment setup for whoever can set payments up; the rest of the button still opens Take a payment.
  assert.match(money, /closest\?\.\('\[data-money-payments-setup\]'\) && canSetUpPayments\(\)\) \{ startPaymentSetup\(\); return; \}\s*openModal\(\{ type:'take_payment' \}\)/);
  assert.match(money, /closest\?\.\('\[data-money-payments-setup\]'\) && canSetUpPayments\(\) && !moneyMutationBusy\(\)\) \{ startPaymentSetup\(\); return; \}/);
  // When the setup closes, readiness is asked again so the pill goes once payments are ready.
  assert.match(money, /Promise\.resolve\(setup\)\.then\(recheckPaymentsSetup, \(\) => openPaymentSettings\(\)\)/);
  // Setup is started from inside the project window (z-index 2147483200): it has to open above it, below guides.
  const z = Number(setup.match(/\.fmp-modal\{position:fixed;inset:0;z-index:(\d+);/)?.[1]);
  assert.ok(z > 2147483200 && z < 2147483300, `payments setup z-index ${z}`);
  // Its header looks like the guided setups': a coloured tag with an icon and a round × close, not a grey pill and a "Close" button (GP-75).
  assert.match(setup, /<div class="fmp-modal-title" aria-hidden="true"><i class="fas fa-[a-z-]+" aria-hidden="true"><\/i><span>Set up payments<\/span><\/div>/);
  // The × is a drawn icon in a block box, not a text glyph: a glyph sits below the button's centre (GP-103).
  assert.match(setup, /<button type="button" class="fmp-modal-close" data-close aria-label="Close payment setup"[^>]*><svg class="fmp-x" viewBox="0 0 24 24"[^>]*aria-hidden="true"[^>]*><path d="M6 6l12 12M18 6L6 18"\/><\/svg><\/button>/);
  assert.match(setup, /\.fmp-modal-close \.fmp-x\{display:block;width:18px;height:18px\}/);
  assert.match(setup, /class="fmp-close"[^>]*><svg class="fmp-x"[^>]*><path d="M6 6l12 12M18 6L6 18"\/><\/svg><\/button>/);
  assert.doesNotMatch(setup, /&times;|×<\/button>/);
  assert.match(setup, /\.fmp-modal-title\{[^}]*color:var\(--primary,#d93025\)/);
});

test('the Finance tab placeholder is its one loading message: styled before mount and marked as a status (GP-9)', async () => {
  const money = await readFile(moneyUrl, 'utf8');
  // The project window paints panelHtml before mount; the runtime keeps a visible role="status" as the tab's only loader.
  assert.match(money, /function panelHtml\(\)\{[^}]*injectCSS\(\);\s*return `<div class="mn-app" data-money-root><div class="mn-shell" data-money-shell><div class="mn-state" role="status"/);
});

test('a receipt is one screen: file beside its review form, applied at a glance, arrow keys between receipts (GP-109)', async () => {
  const [money, receipts, picker] = await Promise.all([
    readFile(moneyUrl, 'utf8'),
    readFile(receiptsUrl, 'utf8'),
    readFile(new URL('../../libraries/date-time-picker/date-time-picker.js', import.meta.url), 'utf8')
  ]);
  // No separate Review & apply step: the ledger, an expense's receipts and an upload batch all open the same screen.
  assert.doesNotMatch(money, /data-money-review-receipt|Review & apply/);
  assert.match(money, /class="mn-modal mn-receipt-screen" data-money-receipt-apply/);
  assert.match(money, /<div class="mn-receipt-preview" data-money-receipt-preview>\$\{receiptPreviewHtml\(receipt\)\}<\/div><div class="mn-receipt-panel">/);
  assert.match(money, /data-money-receipt-state="applied"/);
  assert.match(money, /data-money-receipt-state="open"/);
  // Previous / Next buttons and the arrow keys, which leave fields, select lists and the date picker alone.
  assert.match(money, /data-money-receipt-move="-1"/);
  assert.match(money, /data-money-receipt-move="1"/);
  assert.match(money, /if \(receiptArrowKey\(event\)\) \{\s*event\.preventDefault\(\);\s*moveReceipt\(event\.key === 'ArrowLeft' \? -1 : 1\);/);
  assert.match(money, /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\),textarea,select/);
  assert.match(money, /keepReceiptDraft\(\);/);
  // Escape with the date picker open closes the picker, not the receipt.
  assert.match(money, /if \(layer\.querySelector\('\.fm-select-list-trigger\[aria-expanded="true"\]'\) \|\| document\.querySelector\('fm-date-time-picker\[popover\]'\)\) return;/);
  // Purchase date and time are optional unless the organization's receipt settings require them.
  assert.match(money, /name="purchase_date" type="date" data-picker-near value="[^"]*" \$\{settings\.require_date \? 'required' : ''\}/);
  assert.match(money, /name="purchase_time" type="time" step="60" data-picker-near value="[^"]*" \$\{settings\.require_time \? 'required' : ''\}/);
  assert.match(money, /require_date:value\.require_date === true, require_time:value\.require_time === true, auto_categorize:value\.auto_categorize !== false/);
  assert.match(money, /data-money-receipt-setting="\$\{key\}"/);
  assert.match(money, /receipts:receiptSettings\(\{ receipts:receiptDraft \}\)/);
  // The shared picker opens on the field itself when asked, not beside the dialog.
  assert.match(picker, /const near=input\.hasAttribute\('data-picker-near'\);/);
  assert.match(picker, /const surface=near\?null:input\.closest/);
  // The shared receipt viewer steps with the arrow keys too.
  assert.match(receipts, /document\.addEventListener\('keydown', onKey, true\)/);
  assert.match(receipts, /document\.removeEventListener\('keydown', onKey, true\)/);
});
