/* public/libraries/apps/settings/feed.js
 *
 * Team posts' settings (docs/architecture/feed-views.md, "Team"), on the settings kit every app uses
 * (docs/architecture/settings.md): one page, the same behind the gear of the Team view and in Settings › Team posts.
 * What can be posted by itself comes from the server (config library kind `team_post_event`), never from here.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || root.FirstMateTeamSettings) return;
  const { esc, object, array } = K, { fa, fold, row, seg, group } = K.kit || K;
  root.PlatformLanguage?.ensure?.(['feed_views']);
  const L = (key, english) => String(root.PlatformLanguage?.text?.('feed_views', key, english) ?? english);
  const api = () => root.ChannelsAPI.feed;

  /** What the server keeps, as the page's record: each automatic post by its id. */
  const recordOf = (answer) => ({ ...answer.settings, automatic:Object.fromEntries(array(answer.automatic).map((one) => [one.id, one.on])) });

  const S = root.FirstMateTeamSettings = K.create({ id:'team', title:() => L('team_settings', 'Team posts'), icon:'fa-users' });
  /** One page: the window is as tall as what is on it. */
  const { open } = S;
  S.open = (_section, options = {}) => open('posts', { only:'posts', title:L('team_settings', 'Team posts'), ...options });
  S.define({
    id:'posts', title:() => L('team_settings', 'Team posts'), icon:'fa-users', find:'feed announcements automatic posts sale won job finished new review new teammate photos added',
    async load(ctx){
      const answer = await ctx.read('team', () => api().settings(ctx.org));
      ctx.data.automatic = array(answer.automatic);
      ctx.doc('team', () => {
        // Only what was changed here is sent: the rest keeps following the library's defaults.
        let held = recordOf(answer);
        const took = (next) => (held = recordOf(next));
        return {
          value:recordOf(answer),
          read:async () => took(await api().settings(ctx.org)),
          write:async (value) => {
            const automatic = Object.fromEntries(Object.entries(object(value.automatic)).filter(([id, on]) => object(held.automatic)[id] !== on));
            const saved = await api().saveSettings(ctx.org, { revision:held.revision, enabled:!!value.enabled, who_can_post:value.who_can_post, ...(Object.keys(automatic).length ? { automatic } : {}) });
            root.dispatchEvent(new CustomEvent('fm:team-settings-saved', { detail:{ orgId:ctx.org } }));
            return took(saved);
          }
        };
      });
    },
    draw(ctx){
      const line = (path, label, icon = '') => `<label class="fmst-row">${icon ? `<span class="fmst-row-icon">${fa(icon)}</span>` : ''}<span class="fmst-row-text"><b>${esc(label)}</b></span><span class="fmst-switch"><input type="checkbox" role="switch" data-path="${esc(path)}" data-as="bool"><span></span></span></label>`;
      return `<div data-doc="team">${group('', line('enabled', L('team_settings', 'Team posts')))}${fold('enabled', `${group('', row({ label:L('team_who_can_post', 'Who can post'), control:seg('who_can_post', [['everyone', L('team_everyone', 'Everyone')], ['managers', L('team_managers', 'Managers')]], L('team_who_can_post', 'Who can post')) }))}${
        group(L('team_by_itself', 'Post by itself when'), ctx.data.automatic.map((one) => line(`automatic.${one.id}`, L(one.label.key, one.label.text), one.icon)).join(''))}`)}</div>`;
    }
  });
})(window);
