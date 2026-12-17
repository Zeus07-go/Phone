import {
  local,
  initVault,
  current,
  wrap,
  unwrap,
  directory,
  payload,
  materialize,
  prepareFile,
  upload,
  refs,
} from './vault.js';
export async function decodeMessage(row, keys) {
  if (!row.cipher_version) return { ...row, legacy: true };
  try {
    const p = await unwrap(row.space_id, row.id, 'post/' + row.priority, row.sender_id, row.body, keys);
    const attachments = await Promise.all(
      p.attachments.map((a) => materialize(a).catch(() => ({ ...a, url: '' }))),
    );
    const voice = row.msg_type === 'voice' ? attachments[0] : null;
    return {
      ...row,
      body: p.text,
      attachments: voice ? [] : attachments,
      voiceItem: voice,
      voice_duration_sec: p.voiceDurationSec,
      transcript: p.transcript,
    };
  } catch {
    return {
      ...row,
      locked: true,
      body: 'Encrypted message · unavailable or invalid signature',
      attachments: [],
      transcript: '',
      voice_storage_path: null,
    };
  }
}
async function pages(query) {
  const data = [];
  for (let offset = 0; ; offset += 500) {
    const r = await query()
      .range(offset, offset + 499)
      .throwOnError();
    data.push(...r.data);
    if (r.data.length < 500) return { data };
  }
}
import { getSupabaseClient, uploadToSupabaseBucket, getSignedStorageUrl } from './supabaseClient.js';

function initialsFrom(name) {
  return (
    String(name || 'OY')
      .trim()
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'OY'
  );
}

export function mapMessageRow(row, threadsByMsg = {}) {
  return {
    id: row.id,
    spaceId: row.space_id,
    senderId: String(row.sender_id),
    senderName: row.sender_name || 'Member',
    text: row.body || '',
    type: row.msg_type || 'text',
    voiceUrl: row.voiceItem?.url || '',
    voiceItem: row.voiceItem,
    legacy: row.legacy,
    locked: row.locked,
    voiceStoragePath: row.voice_storage_path || '',
    voiceDurationSec: row.voice_duration_sec || 0,
    transcript: row.transcript || '',
    transcriptOpen: false,
    attachments: Array.isArray(row.attachments)
      ? row.attachments
          .filter((a) => a?.storagePath)
          .map((a) => ({ ...a, url: row.cipher_version ? a.url || '' : '' }))
      : [],
    acknowledgedBy: row.acknowledged_by || [],
    edited: !!row.edited_at,
    createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
    stamped: Boolean(row.stamped),
    stampedAt: row.stamped_at ? new Date(row.stamped_at).getTime() : null,
    priority: row.priority || 'normal',
    ribbonId: row.ribbon_id || null,
    inked: row.ink_mode
      ? {
          mode: row.ink_mode,
          label: row.ink_label || 'Inked',
          durationMs: Number(row.ink_duration_ms || 0),
          expiresAt: row.expires_at ? new Date(row.expires_at).getTime() : null,
        }
      : null,
    threads: threadsByMsg[row.id] || [],
  };
}

let cachedRows = new Map();
window.addEventListener('oye-logout', () => cachedRows.clear());
async function allMessages(sb, ids) {
  const v = current();
  const cache = cachedRows,
    rows = [];
  for (let i = 0; i < ids.length; i += 60) {
    const part = ids.slice(i, i + 60);
    const { data } = await pages(() =>
      sb
        .from('messages')
        .select(
          'id,space_id,edited_at,stamped,stamped_at,acknowledged_by,ribbon_id,expires_at,created_at,cipher_version',
        )
        .in('space_id', part)
        .order('created_at')
        .order('id'),
    );
    const missing = [];
    for (const ref of data) {
      const old = cache.get(ref.id);
      if (ref.body !== undefined) rows.push(ref);
      else if (
        old &&
        old.space_id === ref.space_id &&
        old.edited_at === ref.edited_at &&
        old.cipher_version === ref.cipher_version
      )
        rows.push({ ...old, ...ref });
      else missing.push(ref.id);
    }
    for (let j = 0; j < missing.length; j += 50) {
      const { data } = await sb
        .from('messages')
        .select('*')
        .in('id', missing.slice(j, j + 50))
        .throwOnError();
      rows.push(...data);
    }
  }
  if (current() !== v) throw Error('Session changed');
  rows.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
  cachedRows = new Map(rows.filter((r) => r.cipher_version && !r.ink_mode).map((r) => [r.id, r]));
  return { data: rows };
}
export function cleanMedia(items) {
  return items.map(({ url, ...item }) => item);
}
class StorageAdapter {
  constructor() {
    this.realtimeChannel = null;
    this.authUserId = null;
  }

  setCloudSession(userId) {
    this.authUserId = userId || null;
  }

  async hydrateFromSupabase(authUser, siteSettings = null) {
    const sb = await getSupabaseClient();
    if (!sb || !authUser?.id) return null;

    const uid = authUser.id;
    if (current()?.uid !== uid) await initVault(uid);
    if (current()?.status === 'revoked')
      throw Error('Device revoked. Clear this browser profile and link a new device.');
    const dirs = new Map(),
      keys = (sid) => {
        if (!dirs.has(sid)) dirs.set(sid, directory(sid));
        return dirs.get(sid);
      };
    const { data: flags } = await pages(() => sb.from('message_flags').select().order('mid'));

    const byMessage = new Map(flags.map((f) => [f.mid, f]));
    const { data: profile } = await sb.rpc('my_settings').throwOnError();
    if (!profile) throw Error('Missing profile');
    const { data: myMemberships } = await pages(() => sb.rpc('my_spaces').order('space_id'));
    const spaceIds = (myMemberships || []).map((m) => m.space_id);
    const pinnedMap = Object.fromEntries((myMemberships || []).map((m) => [m.space_id, Boolean(m.pinned)]));

    let spaces = [];
    const messages = {};
    const ribbons = {};

    if (spaceIds.length > 0) {
      const [spacesRes, membersRes, msgsRes, ribbonsRes, threadsRes] = await Promise.all([
        pages(() =>
          sb
            .from('spaces')
            .select('*')
            .in('id', spaceIds)
            .order('last_activity_at', { ascending: false })
            .order('id'),
        ),
        pages(() =>
          sb
            .from('space_members')
            .select('space_id, user_id, profiles(id, display_name, handle, avatar_color)')
            .in('space_id', spaceIds)
            .order('space_id')
            .order('user_id'),
        ),
        allMessages(sb, spaceIds),
        pages(() => sb.from('blur_ribbons').select('*').in('space_id', spaceIds).order('id')),
        pages(() =>
          sb
            .from('message_threads')
            .select('*')
            .in('space_id', spaceIds)
            .order('created_at', { ascending: true })
            .order('id'),
        ),
      ]);

      for (const result of [spacesRes, membersRes, msgsRes, ribbonsRes, threadsRes])
        if (result.error) throw result.error;
      const membersBySpace = {};
      for (const row of membersRes.data || []) {
        if (!membersBySpace[row.space_id]) membersBySpace[row.space_id] = [];
        if (row.profiles) membersBySpace[row.space_id].push(row.profiles);
      }

      const threadsByMsg = {};
      for (const t of threadsRes.data || []) {
        if (!threadsByMsg[t.message_id]) threadsByMsg[t.message_id] = [];
        threadsByMsg[t.message_id].push({
          id: t.id,
          senderId: t.sender_id,
          senderName: t.sender_name,
          text: t.cipher_version
            ? await unwrap(
                t.space_id,
                t.id,
                'reply/' + t.message_id,
                t.sender_id,
                t.body,
                await keys(t.space_id),
              ).catch(() => 'Encrypted reply unavailable')
            : t.body,
          createdAt: new Date(t.created_at).getTime(),
        });
      }

      spaces = (spacesRes.data || []).map((s) => {
        const roster = membersBySpace[s.id] || [];
        const other = s.kind === 'direct' ? roster.find((p) => p.id !== uid) : null;
        const displayName = other ? other.display_name : s.name;
        const color = other?.avatar_color || '#9E4C46';
        return {
          id: s.id,
          kind: s.kind,
          membership: myMemberships.find((m) => m.space_id === s.id),
          name: displayName,
          handle: other?.handle || undefined,
          goal: s.goal || undefined,
          members: roster.map((p) => p.display_name),
          memberProfiles: roster,
          avatarColor: color,
          initials: initialsFrom(displayName),
          muted: myMemberships.find((m) => m.space_id === s.id)?.muted,
          owner: myMemberships.find((m) => m.space_id === s.id)?.role === 'owner',
          inviteCode: s.invite_code || null,
          expiresAt: s.expires_at ? new Date(s.expires_at).getTime() : null,
          dissolved: Boolean(s.dissolved),
          receipt: s.receipt_json || null,
          pinned: Boolean(pinnedMap[s.id]),
          unreadDensity: 0,
          lastActivityAt: s.last_activity_at ? new Date(s.last_activity_at).getTime() : Date.now(),
          autoCompressThreshold: s.auto_compress_threshold || siteSettings?.default_auto_compress || 14,
          dormantAfterDays: s.dormant_after_days || 14,
        };
      });

      await Promise.all(
        spaces.map(async (s) => {
          messages[s.id] = [];
          s.topicPins = Object.create(null);
        }),
      );

      for (const row of msgsRes.data || []) {
        if (
          row.expires_at &&
          Date.parse(row.expires_at) <= Date.now() &&
          !(row.stamped && row.ink_mode === 'duration')
        )
          continue;
        if (row.ink_mode === 'room' && spaces.find((x) => x.id === row.space_id)?.dissolved) continue;
        const flag = byMessage.get(row.id);
        if (flag?.hidden) continue;
        if (flag?.private_topic && !row.ink_mode) {
          const link = await unwrap(
            row.space_id,
            row.id,
            'private-topic',
            uid,
            flag.private_topic,
            await keys(row.space_id),
          ).catch(() => null);
          const sp = spaces.find((s) => s.id === row.space_id);
          if (
            sp &&
            link &&
            link.choice !== 'auto' &&
            (link.choice === null || typeof link.choice === 'string')
          )
            sp.topicPins[row.id] = link.choice;
        }
        const mapped = mapMessageRow(await decodeMessage(row, await keys(row.space_id)), threadsByMsg);
        if (mapped.type === 'voice' && !mapped.locked && !mapped.inked)
          mapped.transcript = (await local('transcript/' + mapped.id)) || mapped.transcript;
        if (flag?.private_analysis && profile.prefs?.cloudAI && !mapped.inked && !mapped.locked) {
          const a = await unwrap(
            row.space_id,
            row.id,
            'private-analysis',
            uid,
            flag.private_analysis,
            await keys(row.space_id),
          ).catch(() => null);
          const sp = spaces.find((x) => x.id === row.space_id);
          if (sp?.membership?.ai_consent && a?.text === mapped.text && a?.goal === (sp.goal || ''))
            mapped.semantic = a;
        }
        mapped.reaction = flag?.reaction;
        mapped.dismissed = !!flag?.dismissed;
        if (!row.cipher_version) {
          if (mapped.voiceStoragePath) {
            const freshVoice = await getSignedStorageUrl('oye-voice', mapped.voiceStoragePath);
            if (freshVoice) mapped.voiceUrl = freshVoice;
          }
          for (const att of mapped.attachments) {
            if (att.storagePath) {
              const freshUrl = await getSignedStorageUrl(att.storageBucket || 'oye-media', att.storagePath);
              if (freshUrl) att.url = freshUrl;
            }
          }
        }
        if (!messages[mapped.spaceId]) messages[mapped.spaceId] = [];
        messages[mapped.spaceId].push(mapped);
      }

      for (const r of ribbonsRes.data || []) {
        const info = r.summary_json?.cipher
          ? await unwrap(
              r.space_id,
              r.id,
              'summary',
              r.summary_json.author,
              r.summary_json.cipher,
              await keys(r.space_id),
            ).catch(() => ({
              title: 'Encrypted summary',
              summary: { points: [], overview: 'Summary unavailable' },
            }))
          : null;
        ribbons[r.id] = {
          id: r.id,
          spaceId: r.space_id,
          title: info?.title || r.title,
          messageCount: r.message_count || 0,
          expanded: false,
          createdAt: new Date(r.created_at).getTime(),
          summary: info?.summary ||
            r.summary_json || { overview: '', points: [], participants: [], provider: 'on-device' },
        };
      }
    }

    for (const sp of spaces)
      if (sp.dissolved && sp.receipt) {
        const items = messages[sp.id].filter((m) => !m.inked && !m.locked);
        sp.receipt.decisions = items
          .filter((m) => m.stamped)
          .map((m) => ({ sender: m.senderName, text: m.text }));
        sp.receipt.links = items.flatMap((m) => m.text.match(/https?:\/\/\S+/g) || []);
        sp.receipt.photos = items.flatMap((m) => m.attachments.filter((a) => a.kind === 'image'));
      }
    const [dropsRes, modesRes] = await Promise.all([
      sb
        .from('parked_drops')
        .select('*')
        .eq('sender_id', uid)
        .eq('released', false)
        .order('created_at', { ascending: false }),
      sb.from('custom_modes').select('*').eq('user_id', uid).order('created_at', { ascending: true }),
    ]);

    if (dropsRes.error || modesRes.error) throw Error('Preferences unavailable');
    const spaceNameById = Object.fromEntries(spaces.map((s) => [s.id, s.name]));
    const parkedDrops = await Promise.all(
      (dropsRes.data || []).map(async (d) => {
        const p = await unwrap(
          d.space_id,
          d.id,
          'post/normal',
          uid,
          d.sealed_payload.text,
          await keys(d.space_id),
        ).catch(() => null);
        return {
          locked: !p,
          failed: d.failed || !p,
          id: d.id,
          spaceId: d.space_id,
          spaceName: spaceNameById[d.space_id] || 'Space',
          text: p?.text || 'Legacy or locked · cancel and recompose',
          attachments: p?.attachments || [],
          inked: d.sealed_payload?.inked || null,
          triggerType: d.trigger_type,
          scheduledAt: d.scheduled_at ? new Date(d.scheduled_at).getTime() : null,
          momentLabel: d.moment_label || '',
          createdAt: new Date(d.created_at).getTime(),
        };
      }),
    );

    const customModes = (modesRes.data || []).map((cm) => ({
      id: cm.id,
      name: cm.name,
      glyph: cm.glyph,
      description: cm.description || '',
      autoTts: Boolean(cm.auto_tts),
      batchDigest: Boolean(cm.batch_digest),
      desaturate: Boolean(cm.desaturate),
      allowLatch: Boolean(cm.allow_latch),
    }));

    return {
      user: {
        id: uid,
        email: authUser.email || '',
        role: profile?.role || 'user',
        name: profile?.display_name || 'OYE User',
        handle: profile?.handle || '@oye',
        avatarColor: profile?.avatar_color || '#B85C32',
        initials: initialsFrom(profile?.display_name || 'OY'),
      },
      spaces,
      messages,
      ribbons,
      parkedDrops,
      focusDigest: spaces.flatMap((sp) =>
        messages[sp.id]
          .filter(
            (m) =>
              !m.dismissed &&
              !m.inked &&
              !m.locked &&
              m.senderId !== uid &&
              m.createdAt > Date.parse(sp.membership?.caught_up),
          )
          .map((m) => ({ ...m, spaceName: sp.name })),
      ),
      customModes,
      activeMode: profile?.active_mode || 'open',
      drivingRules: profile?.driving_rules || {
        scope: 'all',
        autoBluetooth: true,
        smartFilter: true,
        voiceLoop: true,
      },
      prefs: profile?.prefs || {
        palette: siteSettings?.default_palette || 'obsidian',
        scheme: siteSettings?.default_scheme || 'dark',
        grain: true,
        tactileAudio: true,
      },
    };
  }

  async createDirectSpaceCloud(otherUserId) {
    const sb = await getSupabaseClient();
    if (!sb) throw new Error('Supabase client unavailable');
    const { data, error } = await sb.rpc('create_direct_space', { p_other_user_id: otherUserId });
    if (error) throw error;
    return data;
  }

  async createGroupSpaceCloud({ kind, name, goal, memberIds, durationHours }) {
    const sb = await getSupabaseClient();
    if (!sb) throw new Error('Supabase client unavailable');
    const { data, error } = await sb.rpc('create_group_space', {
      p_kind: kind,
      p_name: name,
      p_goal: goal || null,
      p_member_ids: memberIds || [],
      p_duration_hours: Number(durationHours || 72),
    });
    if (error) throw error;
    return data;
  }

  async joinFiniteRoomCloud(inviteCode) {
    const sb = await getSupabaseClient();
    if (!sb) throw new Error('Supabase client unavailable');
    const { data, error } = await sb.rpc('join_finite_room', { p_invite_code: inviteCode });
    if (error) throw error;
    return data;
  }

  async syncProfileToCloud(user, activeMode, drivingRules, prefs) {
    const sb = await getSupabaseClient();
    if (!sb || !this.authUserId) return;
    if (user.id !== this.authUserId) return;
    const { error } = await sb
      .from('profiles')
      .update({
        display_name: user.name,
        handle: user.handle,
        avatar_color: user.avatarColor,
        active_mode: activeMode,
        driving_rules: drivingRules,
        prefs,
      })
      .eq('id', this.authUserId);
    if (error) throw error;
  }
  async syncMessageToCloud(msg, progress) {
    const sb = await getSupabaseClient();
    if (!sb || msg.senderId !== this.authUserId) throw Error('Session unavailable');
    const content = payload(msg);
    if (msg.voiceItem) {
      const { url, ...rest } = msg.voiceItem;
      content.attachments = [rest];
    }
    const body = await wrap(msg.spaceId, msg.id, 'post/' + (msg.priority || 'normal'), content);
    await upload(content.attachments, progress, msg.id);
    if (progress) progress(0, 0);
    const { data, error, status } = await sb
      .from('messages')
      .insert({
        id: msg.id,
        space_id: msg.spaceId,
        sender_id: String(msg.senderId),
        sender_name: msg.senderName,
        body,
        msg_type: msg.type || 'text',
        voice_url: null,
        voice_storage_path: msg.voiceStoragePath || null,
        voice_duration_sec: null,
        transcript: null,
        attachments: refs(content.attachments),
        stamped: Boolean(msg.stamped),
        stamped_at: msg.stampedAt ? new Date(msg.stampedAt).toISOString() : null,
        priority: msg.priority || 'normal',
        ribbon_id: msg.ribbonId || null,
        ink_mode: msg.inked?.mode || null,
        ink_label: msg.inked?.label || null,
        ink_duration_ms: msg.inked?.durationMs || null,
        expires_at: msg.inked?.expiresAt ? new Date(msg.inked.expiresAt).toISOString() : null,
      })
      .select()
      .single();
    if (error && error.code === '23505') {
      const { data: existing } = await sb
        .from('messages')
        .select()
        .eq('id', msg.id)
        .eq('sender_id', msg.senderId)
        .eq('space_id', msg.spaceId)
        .maybeSingle()
        .throwOnError();
      if (!existing) throw Object.assign(Error('Message was withdrawn'), { permanent: true });
      return existing;
    }
    if (error)
      throw Object.assign(Error('Send failed'), {
        permanent: status >= 400 && status < 500 && status !== 408 && status !== 429,
      });
    return data;
  }

  async deleteMessageFromCloud(messageId) {
    const sb = await getSupabaseClient();
    if (!sb || !this.authUserId) return;
    try {
      await sb.from('messages').delete().eq('id', messageId);
    } catch {}
  }

  async syncThreadReplyToCloud(spaceId, messageId, reply) {
    const sb = await getSupabaseClient();
    if (!sb || !this.authUserId) return;
    await sb
      .from('message_threads')
      .insert({
        id: reply.id,
        space_id: spaceId,
        message_id: messageId,
        sender_id: String(reply.senderId || this.authUserId),
        sender_name: reply.senderName,
        body: await wrap(spaceId, reply.id, 'reply/' + messageId, reply.text),
      })
      .throwOnError();
  }

  async syncRibbonToCloud(ribbon) {
    const sb = await getSupabaseClient();
    await sb
      .from('blur_ribbons')
      .update({
        title: 'Blur Ribbon',
        summary_json: {
          author: this.authUserId,
          cipher: await wrap(ribbon.spaceId, ribbon.id, 'summary', {
            title: ribbon.title,
            summary: ribbon.summary,
          }),
        },
      })
      .eq('id', ribbon.id)
      .select('id')
      .single()
      .throwOnError();
  }

  async deleteRibbonFromCloud(ribbonId) {
    const sb = await getSupabaseClient();
    if (!sb || !this.authUserId) return;
    await sb.from('blur_ribbons').delete().eq('id', ribbonId).select('id').single().throwOnError();
  }
  async syncParkedDropToCloud(d) {
    const boxed = await wrap(d.spaceId, d.id, 'post/normal', payload(d));
    await upload(d.attachments);
    const sb = await getSupabaseClient();
    await sb
      .from('parked_drops')
      .insert({
        id: d.id,
        space_id: d.spaceId,
        sender_id: this.authUserId,
        trigger_type: d.triggerType,
        scheduled_at: d.scheduledAt ? new Date(d.scheduledAt).toISOString() : null,
        moment_label: d.momentLabel,
        sealed_payload: {
          text: boxed,
          attachments: refs(d.attachments),
          inked: d.inked,
        },
      })
      .throwOnError();
  }
  async syncCustomModeToCloud(mode) {
    const sb = await getSupabaseClient();
    if (!sb || !this.authUserId) return;
    await sb
      .from('custom_modes')
      .upsert({
        id: mode.id,
        user_id: this.authUserId,
        name: mode.name,
        glyph: mode.glyph,
        description: mode.description || '',
        auto_tts: Boolean(mode.autoTts),
        batch_digest: Boolean(mode.batchDigest),
        desaturate: Boolean(mode.desaturate),
        allow_latch: Boolean(mode.allowLatch),
      })
      .throwOnError();
  }
  async uploadAttachment(file, bucket = 'oye-media', maxMb = 25) {
    if (!this.authUserId) throw new Error('Sign in required to upload media.');
    return prepareFile(file, bucket, maxMb);
  }
  async unsubscribeSupabaseRealtime() {
    clearTimeout(this.flagTimer);
    if (!this.realtimeChannel) return;
    const sb = await getSupabaseClient();
    if (sb) sb.removeChannel(this.realtimeChannel);
    this.realtimeChannel = null;
  }

  async subscribeSupabaseRealtime(handlers) {
    const sb = await getSupabaseClient();
    if (!sb || !this.authUserId) return;
    await this.unsubscribeSupabaseRealtime();

    this.realtimeChannel = sb
      .channel('oye_production_realtime')
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'devices', filter: 'owner=eq.' + this.authUserId },
        (p) => handlers.onDeviceChanged?.(p.new),
      )
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (p) =>
        handlers.onMessageInsert?.(p.new),
      )
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, (p) =>
        handlers.onMessageUpdate?.(p.new),
      )
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'messages' }, (p) =>
        handlers.onMessageDelete?.(p.old),
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'blur_ribbons' }, (p) =>
        handlers.onRibbonChange?.(p.eventType, p.new, p.old),
      )
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'message_threads' }, (p) =>
        handlers.onThreadInsert?.(p.new),
      )
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'spaces' }, (p) =>
        handlers.onSpaceUpdate?.(p.new),
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'devices', filter: 'owner=eq.' + this.authUserId },
        (p) => handlers.onNewDevice?.(p.new),
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'contact_requests',
          filter: 'recipient=eq.' + this.authUserId,
        },
        (p) => handlers.onRequest?.(p.new),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'message_flags', filter: 'owner=eq.' + this.authUserId },
        () => {
          clearTimeout(this.flagTimer);
          this.flagTimer = setTimeout(() => handlers.onReady?.(), 400);
        },
      )
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'space_members' }, (p) =>
        handlers.onMembershipInsert?.(p.new),
      )
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'site_settings' }, (p) =>
        handlers.onSiteSettingsUpdate?.(p.new),
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'parked_drops',
          filter: 'sender_id=eq.' + this.authUserId,
        },
        () => handlers.onParkChange?.(),
      )
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'space_members' }, (p) =>
        handlers.onPreference?.(p.new),
      )
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'space_members' }, () =>
        handlers.onReady?.(),
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') handlers.onReady?.();
      });
  }
}

export const storageAdapter = new StorageAdapter();
