(function () {
  'use strict';
  /**
   * "What do you want to use FirstMate for?" (GP-263, docs/architecture/signup-journey.md). The answer is the signup
   * variable `signup.use_case`, and the apps it turns on or off are decided here, in code: change USE_CASES to change
   * what an answer does. The incoming variables only pick which answer starts selected; any of them may be missing.
   * Every flag below must be listed as "$user" in this page's effects (signup-sandbox/service.ts, SEED_PAGES), or the
   * sandbox ignores it.
   */
  window.SignupSandboxPages = window.SignupSandboxPages || {};
  const OFF_BUT_PHOTOS = {
    'platform.money': false, 'platform.materials': false, 'platform.documents': false, 'apps.channels': false,
    'apps.crew': false, 'apps.checklists': false, 'apps.equipment': false, 'platform.scheduling': false
  };
  const USE_CASES = [
    { id: 'photos_only', icon: 'fa-camera', title: 'Job photos', copy: 'Take, organize and share photos of every job. Nothing else to set up.',
      flags: { ...OFF_BUT_PHOTOS, 'platform.project_photos': true, 'platform.photos_feed': true, 'photos.markup': true, 'firstmeasure.report_orders': false } },
    { id: 'measurement_reports', icon: 'fa-ruler-combined', title: 'Measurement reports', copy: 'Order roof and exterior measurement reports for your jobs.',
      flags: { ...OFF_BUT_PHOTOS, 'platform.project_photos': true, 'platform.photos_feed': false, 'photos.markup': true, 'firstmeasure.report_orders': true } },
    { id: 'full_platform', icon: 'fa-layer-group', title: 'Run my whole business', copy: 'Projects, photos, reports, proposals, money, scheduling and your team in one place.',
      flags: {} },
    { id: 'not_sure', icon: 'fa-compass', title: 'Not sure yet', copy: 'Start with everything and turn off what you do not need later.', flags: {} }
  ];

  /** Which answer starts selected, from what we knew before signup. Loose: every variable may be missing. */
  function suggested(journey) {
    if (journey.is('signup.use_case', 'photos_only') || journey.is('signup.use_case', 'measurement_reports') || journey.is('signup.use_case', 'full_platform')) return String(journey.get('signup.use_case'));
    const ad = String(journey.get('ad.id') || '').toLowerCase();
    if (/photo|camera|companycam/.test(ad) || journey.is('landing.page', 'photos')) return 'photos_only';
    if (/measure|report/.test(ad) || journey.is('landing.page', 'measurements')) return 'measurement_reports';
    return 'full_platform';
  }

  function styles() {
    if (document.getElementById('spg-use-case-styles')) return;
    const s = document.createElement('style');
    s.id = 'spg-use-case-styles';
    s.textContent = `
      .uc h1{font-size:clamp(20px,4.6vw,26px);margin:4px 0 6px;line-height:1.25}
      .uc-kicker{font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#d93025}
      .uc-lead{color:#475467;margin:0 0 18px;line-height:1.5}
      .uc-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:10px}
      .uc-option{display:flex;gap:12px;align-items:flex-start;border:1.5px solid #e4e7ec;border-radius:12px;padding:14px;cursor:pointer;min-height:44px;background:#fff;text-align:left;font:inherit;color:inherit;width:100%;box-sizing:border-box}
      .uc-option:hover{border-color:#c8ccd3}
      .uc-option[aria-checked="true"]{border-color:#d93025;background:#fff6f5}
      .uc-option:focus-visible{outline:2px solid #1a73e8;outline-offset:2px}
      .uc-icon{flex:0 0 36px;height:36px;border-radius:10px;background:#f2f4f7;display:flex;align-items:center;justify-content:center;color:#344054}
      .uc-option[aria-checked="true"] .uc-icon{background:#d93025;color:#fff}
      .uc-option strong{display:block;font-size:15px;margin-bottom:2px}
      .uc-option small{display:block;color:#667085;line-height:1.4;font-size:13px}
      .uc-actions{display:flex;justify-content:flex-end;margin-top:18px}
      .uc-primary{background:#d93025;border:none;color:#fff;border-radius:10px;padding:12px 18px;font-weight:600;font-size:14px;font-family:inherit;cursor:pointer;min-height:44px}
      .uc-primary:disabled{opacity:.6;cursor:default}
      .uc-error{color:#b42318;font-size:13px;margin-top:10px}
      @media (max-width:520px){.uc-actions{position:sticky;bottom:0;background:#fff;padding-top:10px}.uc-primary{width:100%}}`;
    document.head.appendChild(s);
  }

  window.SignupSandboxPages.spg_use_case = {
    render(container, ctx) {
      styles();
      const journey = ctx.journey || { get: () => undefined, is: () => false, set: async () => undefined };
      let selected = suggested(journey);
      container.innerHTML = `
        <div class="uc"><div class="uc-kicker">Getting started</div>
        <h1>What do you want to use FirstMate for?</h1>
        <p class="uc-lead">We'll turn on what you need. You can add more apps any time.</p>
        <div class="uc-list" role="radiogroup" aria-label="What you want to use FirstMate for"></div>
        <div class="uc-error" hidden></div>
        <div class="uc-actions"><button type="button" class="uc-primary">Continue <i class="fa-solid fa-arrow-right"></i></button></div></div>`;
      const list = container.querySelector('.uc-list');
      const error = container.querySelector('.uc-error');
      const button = container.querySelector('.uc-primary');
      const draw = () => {
        list.innerHTML = '';
        for (const option of USE_CASES) {
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'uc-option';
          row.setAttribute('role', 'radio');
          row.setAttribute('aria-checked', String(option.id === selected));
          row.dataset.useCase = option.id;
          row.innerHTML = `<span class="uc-icon"><i class="fa-solid ${option.icon}"></i></span><span><strong></strong><small></small></span>`;
          row.querySelector('strong').textContent = option.title;
          row.querySelector('small').textContent = option.copy;
          row.addEventListener('click', () => { selected = option.id; draw(); });
          list.appendChild(row);
        }
      };
      draw();
      button.addEventListener('click', async () => {
        const option = USE_CASES.find((entry) => entry.id === selected) || USE_CASES[2];
        button.disabled = true;
        error.hidden = true;
        try {
          await journey.set({ 'signup.use_case': option.id });
          await ctx.complete({ app_flags: option.flags });
        } catch (failure) {
          error.textContent = failure && failure.message ? failure.message : 'That did not save. Try again.';
          error.hidden = false;
          button.disabled = false;
        }
      });
    }
  };
})();
