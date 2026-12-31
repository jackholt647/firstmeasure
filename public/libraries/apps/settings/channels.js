/* public/libraries/apps/settings/channels.js
 *
 * Channels' settings: your own notifications, the company's channels and what is kept of a huddle. On the settings kit
 * (docs/architecture/settings.md), so the gear in Channels and Settings › Channels show the same pages.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || !root.FirstMateAppSettings || root.FirstMateChannelsSettings) return;
  const { esc, clean, object, array, fa, row, group, toggle, seg, fold, button, chip } = K, { t, may, save, adder, onAdd } = root.FirstMateAppSettings;
  const manages = () => may('manage_channels|manage_company_settings');
  const api = () => root.ChannelsAPI;

  const S = K.create({ id:'channels', kept:['me'], title:() => t('channels', 'Channels'), icon:'fa-hashtag' });

  S.define({
    id:'me', mine:true, icon:'fa-bell', title:() => t('channels_me', 'Your notifications'), find:'channel notifications mentions mute do not disturb', allowed:(ctx) => ctx.can('channels.attention_v2'),
    async load(ctx){ ctx.data.me ||= object((await ctx.read('me', () => api().preferences.collaboration(ctx.org))).preferences); },
    draw(ctx){
      ctx.doc('me', () => ({
        value:{ ...ctx.data.me, default_notify_level:ctx.data.me.default_notify_level || 'mentions', dnd:object(ctx.data.me.dnd) },
        write:async (value) => { ctx.data.me = object((await api().preferences.updateCollaboration(ctx.org, { default_notify_level:value.default_notify_level, send_mode:'enter', dnd:{ ...object(value.dnd), enabled:value.dnd?.enabled === true } })).preferences); return null; }
      }));
      return `<div data-doc="me">${group('', `<div class="fmst-row" title="${esc(t('channels_tell_tip', 'A channel you set yourself keeps its own choice.'))}"><span class="fmst-row-icon">${fa('fa-bell')}</span><span class="fmst-row-text"><b>${esc(t('channels_tell', 'Tell me about'))}</b></span>${seg('default_notify_level', [['all', t('channels_all', 'Everything')], ['mentions', t('channels_mentions', 'Mentions and replies')], ['muted', t('channels_nothing', 'Nothing')]], t('channels_tell', 'Tell me about'))}</div>
        ${toggle('dnd.enabled', t('channels_pause', 'Pause notifications'), { icon:'fa-moon' })}`)}</div>`;
    }
  });

  S.define({
    id:'channels', icon:'fa-hashtag', title:() => t('channels_list', 'Channels'), find:'team channels create new archive restore private public project threads', allowed:manages,
    async load(ctx){ ctx.data.channels = array((await ctx.read('channels', () => api().channels.list(ctx.org, { include_archived:1 }))).channels); },
    draw(ctx){
      const all = ctx.data.channels, team = all.filter((one) => ['public', 'private'].includes(one.type)), now = team.filter((one) => !one.archived_at), old = team.filter((one) => one.archived_at), projects = all.filter((one) => one.type === 'project').slice(0, 12);
      const people = (one) => Number(one.member_count) === 1 ? t('channels_member', '1 member') : t('channels_members', '{count} members', { count:Number(one.member_count) || 0 });
      const line = (one, icon, control = '') => row({ icon, label:one.display_name || one.name, note:[people(one), clean(one.topic)].filter(Boolean).join(' · '), control });
      const act = (one, name, words) => `${one.type === 'private' ? chip(t('channels_private', 'Private')) : ''}${button(words, `data-act="${name}" data-channel="${esc(one.id)}"`)}`;
      return {
        html:`${group('', `${now.map((one) => line(one, one.type === 'private' ? 'fa-lock' : 'fa-hashtag', act(one, 'archive', t('channels_archive', 'Archive')))).join('')}${adder(t('channels_new', 'New channel'), { before:'#' })}`)}
          ${old.length ? group(t('channels_archived', 'Archived'), old.map((one) => line(one, 'fa-box-archive', act(one, 'restore', t('channels_restore', 'Restore')))).join('')) : ''}
          ${projects.length ? group(t('channels_projects', 'Project threads'), projects.map((one) => line(one, 'fa-folder')).join('')) : ''}`,
        ready:(view) => onAdd(view, async (name) => {
          try { ctx.say('saving'); await api().channels.create(ctx.org, { type:'public', name, topic:'', member_user_ids:[] }); ctx.fresh('channels'); ctx.say('saved'); ctx.refresh(); }
          catch (error) { ctx.say('failed', error?.message); }
        })
      };
    },
    async act(ctx, act, hit){
      const run = async () => {
        hit.disabled = true;
        try { ctx.say('saving'); await (act === 'archive' ? api().channels.archive : api().channels.unarchive)(ctx.org, hit.dataset.channel); ctx.fresh('channels'); ctx.say('saved'); ctx.refresh(); }
        catch (error) { hit.disabled = false; ctx.say('failed', error?.message); }
      };
      if (act === 'archive') ctx.confirm(hit, t('channels_archive_sure', 'Archive it?'), run); else void run();
    }
  });

  S.define({
    id:'huddles', icon:'fa-headset', title:() => t('channels_huddles', 'Huddles'), find:'huddle recording video audio screens retention', allowed:manages,
    draw(ctx){
      const now = root.Portal?.capabilities, raw = object(now?.current?.()).raw?.['channels.record_video'];
      ctx.doc('huddles', () => ({
        // What is chosen for video stays chosen while recording is off.
        value:{ recording:now?.value?.('channels.recording', false) === true, video:raw === undefined ? now?.definition?.('channels.record_video')?.default !== false : raw === true },
        write:async (value) => {
          await save(ctx, 'channels.settings.save', { record_huddles:value.recording, record_video:value.video });
          await now?.load?.({ refresh:true });
          return null;
        }
      }));
      return `<div data-doc="huddles">${group('', `${toggle('recording', t('channels_keep', 'Keep a recording'), { icon:'fa-record-vinyl', attrs:`title="${esc(t('channels_keep_tip', 'Everyone sees that it is recorded. The recording is kept in the conversation and its files.'))}"` })}${fold('recording', toggle('video', t('channels_video', 'With cameras and shared screens')))}`)}</div>`;
    }
  });
  root.FirstMateChannelsSettings = S;
})(window);
