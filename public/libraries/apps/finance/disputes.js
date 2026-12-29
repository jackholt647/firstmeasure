/* public/libraries/apps/finance/disputes.js
 *
 * What a card dispute is answered with: the questions the bank asks for each reason, and the files that help. Loaded with
 * the form that answers one (forms-in.js, `respond`). Its words are in the financials namespace of the language catalog.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { clean } = core;
  const t = (key, text) => globalThis.PlatformLanguage?.text?.('financials', key, text) ?? text;

  const COMMON_FIELDS = [
    { key:'service_description', type:'textarea', label:() => t('m_575d93c825e45f', 'What you provided'), tip:() => t('m_7c5c8197fe1bcf', 'The work or product, where and when, as the customer agreed to it.') },
    { key:'service_date', type:'date', label:() => t('m_c514811aa5b1e2', 'Date the work was finished'), tip:() => t('m_ebced8479dc6e1', 'Leave blank if the work is not finished yet.') },
    { key:'customer_communication', type:'textarea', label:() => t('m_e49d3788da794d', 'Contact with the customer'), tip:() => t('m_8d136c752e2414', 'Emails, texts or calls that show the customer knew about and accepted the charge. Attach copies below.') }
  ];
  const CATEGORIES = [
    { id:'fraud', label:() => t('m_7b310b7b3d4860', 'Fraud or not recognized'), docs:['contract', 'invoice', 'photos', 'messages'],
      fields:[{ key:'cardholder_proof', type:'textarea', label:() => t('m_669970f4a85a80', 'How you know the cardholder made this purchase'), tip:() => t('m_34991dd4aadced', "A signed contract or proposal, meeting them in person, work done at the cardholder's billing address, earlier payments they did not dispute.") }] },
    { id:'not_received', label:() => t('m_ff2196ccbfddb1', 'Work not done or not received'), docs:['completion', 'photos', 'invoice', 'messages'],
      fields:[{ key:'delivery_proof', type:'textarea', label:() => t('m_623466829347ce', 'Proof the work was done'), tip:() => t('m_e653591fc9e5c1', 'Completion date, sign-off or inspection, before and after photos.') }] },
    { id:'not_as_described', label:() => t('m_b138f1bd9b33ba', 'Not as described or defective'), docs:['contract', 'photos', 'warranty', 'messages'],
      fields:[{ key:'quality_rebuttal', type:'textarea', label:() => t('m_90178a801ab7f9', 'Why the work matched what was agreed'), tip:() => t('m_046b644a7378ee', 'Point to the contract scope, warranties, and any offer to fix an issue that the customer turned down.') }] },
    { id:'duplicate', label:() => t('m_da70f3de56c157', 'Duplicate or paid another way'), docs:['invoice', 'receipts'],
      fields:[{ key:'duplicate_explanation', type:'textarea', label:() => t('m_c31a4d2cbc3569', 'Why these are separate charges'), tip:() => t('m_3ceaf41f583200', 'Name the other charge (date and amount) and what each one paid for, for example a deposit and the final payment.') }] },
    { id:'credit_not_processed', label:() => t('m_9f90950e5d95c7', 'Refund not processed'), docs:['refund_policy', 'contract', 'messages'],
      fields:[{ key:'refund_rebuttal', type:'textarea', label:() => t('m_8ff5b7093e2c03', 'Why no refund is owed'), tip:() => t('m_faf4e18795cb63', 'Quote your refund policy and when the customer accepted it, or show the refund was already made.') }] },
    { id:'cancelled', label:() => t('m_9863f11d60b2fa', 'Cancelled'), docs:['contract', 'refund_policy', 'messages'],
      fields:[{ key:'cancellation_rebuttal', type:'textarea', label:() => t('m_37bb0f600a07e2', "Why the cancellation doesn't apply"), tip:() => t('m_c53f49554e5149', 'Your cancellation terms, when the customer accepted them, and whether work had already started.') }] },
    { id:'incorrect_amount', label:() => t('m_c96a8092e88e9a', 'Wrong amount'), docs:['contract', 'change_orders', 'invoice'],
      fields:[{ key:'amount_explanation', type:'textarea', label:() => t('m_308a3d5b547dd5', 'Why the amount is right'), tip:() => t('m_10a4cd453d62e6', 'Show the signed amount, any change orders, and the invoice that matches the charge.') }] },
    { id:'other', label:() => t('m_44f003d0d61c95', 'Something else'), docs:['contract', 'invoice', 'messages'], fields:[] }
  ];
  const DOC_LABELS = {
    contract:() => t('m_0513a3bdf25864', 'Signed contract'),
    invoice:() => t('m_1d5ea39cc421fc', 'Invoice'),
    photos:() => t('m_3b3686892868de', 'Photos of the work'),
    messages:() => t('m_e25508b43befdf', 'Emails or texts'),
    completion:() => t('m_b35ddf74715df9', 'Completion sign-off'),
    warranty:() => t('m_ce136d616af520', 'Warranty'),
    receipts:() => t('m_1efb698e62ef77', 'Receipts for both charges'),
    refund_policy:() => t('m_a97cf7217333f7', 'Refund policy'),
    change_orders:() => t('m_9b66c8f287b44d', 'Change orders')
  };
  function categoryFor(dispute){
    const reason = clean(dispute.reason).toLowerCase();
    const code = clean(dispute.reason_code);
    if (/fraud|not authori[sz]ed|not recogni[sz]ed|no cardholder|unauthori/.test(reason) || /^10\./.test(code) || ['4837', '4840', '4849', '4863', '4870', '4871'].includes(code)) return 'fraud';
    if (/duplicate|paid by other means/.test(reason) || code === '12.6' || code === '4834') return 'duplicate';
    if (/not received|not provided|non.?receipt/.test(reason) || code === '13.1' || code === '4855') return 'not_received';
    if (/not as described|defective|quality|counterfeit|misrepresent/.test(reason) || ['13.3', '13.4', '13.5', '4853'].includes(code)) return 'not_as_described';
    if (/credit not processed|refund/.test(reason) || code === '13.6' || code === '4860') return 'credit_not_processed';
    if (/cancel/.test(reason) || ['13.2', '13.7', '4841'].includes(code)) return 'cancelled';
    if (/incorrect amount|amount/.test(reason) || code === '12.5') return 'incorrect_amount';
    return 'other';
  }

  core.evidence = { categories:CATEGORIES, common:COMMON_FIELDS, docs:DOC_LABELS, categoryFor };
})();
