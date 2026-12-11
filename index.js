// Tikitaka - SillyTavern Real-Time Awareness Extension
// 프롬프트가 만들어지기 직전에
//   1) 현재 시각 프롬프트 주입 (Real-Time, 캐릭터/그룹별 시간대 지원)
//   2) 각 메시지 앞에 시간 스탬프 부착 (프롬프트 사본에만 적용, AI 에코 자동 제거 지원)
//   3) 답장 간격이 길면 경과 시간 알림 주입 (Message Gap)

const EXTENSION_KEY = 'tikitaka';
const PROMPT_SLOT = 'msg_gap_awareness';   // 기존 단독 확장과 같은 슬롯 이름 유지
const REALTIME_SLOT = 'tikitaka_realtime'; // 리얼타임 현재 시간 프롬프트 슬롯

// setExtensionPrompt에 넘길 위치/역할 상수
const IN_PROMPT = 0;      // After Main Prompt / Story String
const IN_CHAT = 1;        // In-chat @ Depth
const BEFORE_PROMPT = 2;  // Before Main Prompt / Story String
const ROLE_SYSTEM = 0;

const DEFAULTS = {
    // 공통 (캐릭터/그룹별 활성화 및 시간대)
    enabledTargets: {},  // { [characterAvatar | "group:<id>"]: true | false }
    targetTimezones: {}, // { [characterAvatar | "group:<id>"]: { enabled: boolean, tz: string } }

    // 1. Message Gap
    gapNotice: true,
    minGapSec: 1800, // 30분
    minGapUnit: 'min',
    gapPos: IN_CHAT,
    gapDepth: 0,
    gapRole: ROLE_SYSTEM,
    tplUserDelay:
        "[Notice: {{user}} replied {{gap}} after {{char}}'s last message.]",
    tplSelfContinuous:
        "[Notice: {{user}} has NOT replied to {{char}}'s last message. {{gap}} have passed since then. " +
        "The next message is a consecutive message from {{char}} alone, following {{char}}'s previous message.]",

    // 2. Real-Time
    realtime: true,
    realtimePos: IN_CHAT,
    realtimeDepth: 4,
    realtimeRole: ROLE_SYSTEM,
    realtimeTpl: '[current time: {{time}} {{date}}]',

    // 3. Prompt Timestamps
    stamp: false,
    stampFormat: 'YYYY-MM-DD ddd HH:mm',
    stampLastN: 20, // 0 = 전부
    stripEchoedStamp: false,

    // 4. Other Settings
    defaultEnabled: false,      // 따로 설정 안 한 캐릭터의 기본값 (기본 꺼짐)
    defaultEnabledGroup: false, // 따로 설정 안 한 그룹의 기본값 (기본 꺼짐)
    ignoreSlashCommands: true,
};

// 자주 쓰는 주요 시간대 (구형 모바일 브라우저 폴백 겸용)
const COMMON_TIMEZONES = [
    ['Asia/Seoul', 'Seoul (Asia/Seoul)'],
    ['Asia/Tokyo', 'Tokyo (Asia/Tokyo)'],
    ['America/New_York', 'New York (America/New_York)'],
    ['America/Chicago', 'Chicago (America/Chicago)'],
    ['America/Denver', 'Denver (America/Denver)'],
    ['America/Los_Angeles', 'Los Angeles (America/Los_Angeles)'],
    ['America/Toronto', 'Toronto (America/Toronto)'],
    ['America/Vancouver', 'Vancouver (America/Vancouver)'],
    ['Pacific/Honolulu', 'Honolulu (Pacific/Honolulu)'],
    ['Europe/London', 'London (Europe/London)'],
    ['Europe/Paris', 'Paris (Europe/Paris)'],
    ['Europe/Berlin', 'Berlin (Europe/Berlin)'],
    ['Europe/Rome', 'Rome (Europe/Rome)'],
    ['Europe/Madrid', 'Madrid (Europe/Madrid)'],
    ['Europe/Moscow', 'Moscow (Europe/Moscow)'],
    ['Asia/Shanghai', 'Shanghai / Beijing (Asia/Shanghai)'],
    ['Asia/Hong_Kong', 'Hong Kong (Asia/Hong_Kong)'],
    ['Asia/Taipei', 'Taipei (Asia/Taipei)'],
    ['Asia/Singapore', 'Singapore (Asia/Singapore)'],
    ['Asia/Bangkok', 'Bangkok (Asia/Bangkok)'],
    ['Asia/Dubai', 'Dubai (Asia/Dubai)'],
    ['Australia/Sydney', 'Sydney (Australia/Sydney)'],
    ['Pacific/Auckland', 'Auckland (Pacific/Auckland)'],
    ['UTC', 'UTC'],
];

const ctx = () => SillyTavern.getContext();
const getMoment = () => SillyTavern.libs?.moment ?? window.moment;


/* ---------- 1. 설정 ---------- */

function saveSettings() {
    ctx().saveSettingsDebounced?.();
}

// 저장 객체 자체를 돌려줘야 saveSettings()가 변경분을 저장함.
function getSettings() {
    const c = ctx();
    if (!c.extensionSettings) c.extensionSettings = {};
    if (!c.extensionSettings[EXTENSION_KEY]) c.extensionSettings[EXTENSION_KEY] = {};
    const s = c.extensionSettings[EXTENSION_KEY];
    for (const [k, v] of Object.entries(DEFAULTS)) {
        if (s[k] === undefined) {
            s[k] = typeof v === 'object' && v !== null ? JSON.parse(JSON.stringify(v)) : v;
        }
    }
    if (!s.enabledTargets || typeof s.enabledTargets !== 'object') s.enabledTargets = {};
    if (!s.targetTimezones || typeof s.targetTimezones !== 'object') s.targetTimezones = {};
    return s;
}

// 현재 열린 캐릭터 또는 그룹 식별
function getTarget() {
    const c = ctx();
    if (c.groupId) {
        const group = c.groups?.find((g) => String(g.id) === String(c.groupId));
        return { key: `group:${c.groupId}`, name: group?.name ?? `Group ${c.groupId}`, isGroup: true };
    }
    if (c.characterId !== undefined && c.characterId !== null) {
        const ch = c.characters?.[c.characterId];
        if (ch?.avatar) return { key: ch.avatar, name: ch.name, isGroup: false };
    }
    return null;
}

function isTargetEnabled(target = getTarget()) {
    if (!target) return false;
    const s = getSettings();
    const val = s.enabledTargets[target.key];
    if (val !== undefined) return !!val;
    return target.isGroup ? !!s.defaultEnabledGroup : !!s.defaultEnabled;
}

function setTargetEnabled(target, on) {
    if (!target) return;
    getSettings().enabledTargets[target.key] = !!on;
    saveSettings();
}

function getTargetTzConfig(target = getTarget()) {
    if (!target) return { enabled: false, tz: '' };
    const raw = getSettings().targetTimezones[target.key];
    if (typeof raw === 'string') return { enabled: !!raw, tz: raw };
    return { enabled: !!raw?.enabled, tz: raw?.tz || '' };
}

function getTargetTimezone(target = getTarget()) {
    const cfg = getTargetTzConfig(target);
    return cfg.enabled ? cfg.tz : '';
}

function setTargetTzConfig(target, patch) {
    if (!target) return;
    const next = { ...getTargetTzConfig(target), ...patch };
    const map = getSettings().targetTimezones;
    if (!next.enabled && !next.tz) delete map[target.key];
    else map[target.key] = next;
    saveSettings();
}


/* ---------- 1-2. 시간대 변환 (Intl.DateTimeFormat — 써머타임 자동 반영) ---------- */

function getLocalTimezone() {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}

const zonedFmtCache = new Map();
function getZonedFormatter(tz) {
    let fmt = zonedFmtCache.get(tz);
    if (!fmt) {
        fmt = new Intl.DateTimeFormat('en-US', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
        });
        zonedFmtCache.set(tz, fmt);
    }
    return fmt;
}

// Date 객체를 지정한 IANA 타임존의 현지 시각 moment 객체로 변환한다 (써머타임 자동 적용)
function toZonedMoment(dateOrMoment, tz) {
    const moment = getMoment();
    const m = moment.isMoment(dateOrMoment) ? dateOrMoment : moment(dateOrMoment);
    if (!tz) return m;
    try {
        const parts = getZonedFormatter(tz).formatToParts(m.toDate());
        const get = (type) => Number(parts.find((p) => p.type === type)?.value ?? 0);
        const hour = get('hour') === 24 ? 0 : get('hour');
        return moment.utc([get('year'), get('month') - 1, get('day'), hour, get('minute'), get('second')]);
    } catch {
        return m;
    }
}

const optFmtCache = new Map();
function formatWithTz(tz, opts, date) {
    const key = `${tz}|${JSON.stringify(opts)}`;
    let fmt = optFmtCache.get(key);
    if (!fmt) {
        fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts });
        optFmtCache.set(key, fmt);
    }
    return fmt.format(date);
}

// 지정한 타임존의 현재 시각으로 날짜/시간 매크로를 치환한다
function applyTimezoneMacros(tpl, tz) {
    const localTz = getLocalTimezone();
    if (!tz) return tpl.replaceAll('{{timezone}}', localTz);

    try {
        const now = new Date();
        const zoned = toZonedMoment(now, tz);
        const vars = {
            timezone: tz,
            time: formatWithTz(tz, { hour: 'numeric', minute: '2-digit', hour12: true }, now),
            date: formatWithTz(tz, { year: 'numeric', month: 'long', day: 'numeric' }, now),
            weekday: formatWithTz(tz, { weekday: 'long' }, now),
            isotime: zoned.format('HH:mm'),
            isodate: zoned.format('YYYY-MM-DD'),
        };
        let out = tpl;
        for (const [k, v] of Object.entries(vars)) {
            out = out.replaceAll(`{{${k}}}`, v);
        }
        return out.replace(/\{\{datetimeformat\s+([^}]+)\}\}/gi, (_m, f) => zoned.format(f.trim()));
    } catch {
        return tpl.replaceAll('{{timezone}}', localTz);
    }
}

function formatTzPreview(tz) {
    try {
        const text = formatWithTz(
            tz || getLocalTimezone(),
            {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                weekday: 'short',
                hour: '2-digit',
                minute: '2-digit',
                timeZoneName: 'short',
            },
            new Date(),
        );
        return `Current time: ${text}`;
    } catch {
        return '';
    }
}


/* ---------- 2. 메시지 시간 읽기 ---------- */

const SLASH_MODEL = 'slash command';
const isSlashMade = (m) =>
    !!m && !m.is_user && !!m.extra && (m.extra.model === SLASH_MODEL || m.extra.type === 'comment');

const isExcluded = (m, s = getSettings()) =>
    !m || m.is_system || (s.ignoreSlashCommands && isSlashMade(m));

const timeCache = new Map();

function parseSendDate(raw) {
    const moment = getMoment();
    if (typeof raw === 'number') {
        const t = moment(raw);
        return t.isValid() ? t : null;
    }
    const str = String(raw);

    // 구버전: "2024-1-1 @12h 30m 15s 123ms"
    const legacy = str.match(/(\d{4})-(\d+)-(\d+) @(\d+)h (\d+)m (\d+)s/);
    if (legacy) {
        const t = moment([+legacy[1], +legacy[2] - 1, +legacy[3], +legacy[4], +legacy[5], +legacy[6]]);
        if (t.isValid()) return t;
    }

    const attempts = [
        () => moment(str, moment.ISO_8601, true),
        () => moment(str, 'LL LT'),
        () => moment(new Date(str)),
    ];
    for (const attempt of attempts) {
        const t = attempt();
        if (t?.isValid()) return t;
    }
    return null;
}

function getTime(msg) {
    const raw = msg?.send_date;
    if (!raw) return null;
    let ms = timeCache.get(raw);
    if (ms === undefined) {
        const t = parseSendDate(raw);
        ms = t ? t.valueOf() : null;
        if (timeCache.size >= 5000) timeCache.clear();
        timeCache.set(raw, ms);
    }
    return ms === null ? null : getMoment()(ms);
}


/* ---------- 3. 간격 문장 만들기 ---------- */

function formatGap(totalSec) {
    const sec = Math.max(0, Math.round(totalSec));
    const days = Math.floor(sec / 86400);
    const hours = Math.floor((sec % 86400) / 3600);
    const mins = Math.floor((sec % 3600) / 60);

    const unit = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
    const parts = [];
    if (days) parts.push(unit(days, 'day'));
    if (hours) parts.push(unit(hours, 'hour'));
    if (mins && !days) parts.push(unit(mins, 'minute'));

    return parts.length ? parts.join(' ') : unit(sec, 'second');
}

function fillTemplate(tpl, vars) {
    let out = tpl;
    for (const [k, v] of Object.entries(vars)) {
        out = out.replaceAll(`{{${k}}}`, v);
    }
    const c = ctx();
    return c.substituteParams ? c.substituteParams(out) : out;
}


/* ---------- 4. 인터셉터 ---------- */

const VALID_POS = [BEFORE_PROMPT, IN_PROMPT, IN_CHAT];

function slotParams(s, posKey, depthKey, roleKey) {
    const pos = VALID_POS.includes(Number(s[posKey])) ? Number(s[posKey]) : IN_CHAT;
    return {
        pos,
        depth: Math.max(0, Number(s[depthKey]) || 0),
        role: Number(s[roleKey]) || 0,
    };
}

function setNote(text, s = getSettings()) {
    const { pos, depth, role } = slotParams(s, 'gapPos', 'gapDepth', 'gapRole');
    ctx().setExtensionPrompt(PROMPT_SLOT, text, pos, depth, false, role);
}

function setRealtime(text, s = getSettings(), tz = '') {
    const c = ctx();
    const { pos, depth, role } = slotParams(s, 'realtimePos', 'realtimeDepth', 'realtimeRole');
    const zonedText = text ? applyTimezoneMacros(text, tz) : '';
    const resolved = zonedText && c.substituteParams ? c.substituteParams(zonedText) : zonedText;
    c.setExtensionPrompt(REALTIME_SLOT, resolved, pos, depth, false, role);
}

function formatStamp(zoned, fmt) {
    if (fmt.startsWith('[') && fmt.endsWith(']') && fmt.length > 2) {
        return `[${zoned.format(fmt.slice(1, -1))}]`;
    }
    return zoned.format(fmt);
}

const stampCache = new Map();
let stampCacheKey = '';

function getStampText(msg, tz, fmt) {
    const raw = msg.send_date;
    if (!raw) return '';
    const key = `${tz}|${fmt}`;
    if (key !== stampCacheKey) {
        stampCache.clear();
        stampCacheKey = key;
    }
    let text = stampCache.get(raw);
    if (text === undefined) {
        const t = getTime(msg);
        text = t ? formatStamp(toZonedMoment(t, tz), fmt) : '';
        if (stampCache.size >= 5000) stampCache.clear();
        stampCache.set(raw, text);
    }
    return text;
}

function addStamps(chat, s, tz = '') {
    const n = Math.floor(Number(s.stampLastN)) || 0;
    const start = n > 0 ? Math.max(0, chat.length - n) : 0;
    const fmt = String(s.stampFormat ?? '') || DEFAULTS.stampFormat;
    for (let i = start; i < chat.length; i++) {
        const msg = chat[i];
        if (isExcluded(msg, s) || typeof msg.mes !== 'string' || !msg.mes) continue;
        const stamp = getStampText(msg, tz, fmt);
        if (stamp) msg.mes = `${stamp}\n${msg.mes}`;
    }
}

const STAMP_TOKEN_RE =
    /\[[^\]]*\]|YYYY|YY|MMMM|MMM|MM|M|Do|DD|D|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|SSS|A|a|ZZ|Z|\s+|./g;
const STAMP_TOKEN_MAP = {
    YYYY: '\\d{4}',
    YY: '\\d{2}',
    MMMM: '[A-Za-z가-힣]{1,24}',
    MMM: '[A-Za-z가-힣]{1,4}\\.?',
    MM: '(?:0[1-9]|1[0-2])',
    M: '(?:1[0-2]|[1-9])',
    Do: '(?:3[01]|[12]\\d|[1-9])(?:st|nd|rd|th)?',
    DD: '(?:0[1-9]|[12]\\d|3[01])',
    D: '(?:3[01]|[12]\\d|[1-9])',
    dddd: '[A-Za-z가-힣]{1,24}',
    ddd: '[A-Za-z가-힣]{1,4}\\.?',
    dd: '[A-Za-z가-힣]{1,2}',
    d: '[0-6]',
    HH: '(?:[01]\\d|2[0-3])',
    H: '(?:2[0-3]|1\\d|\\d)',
    hh: '(?:0[1-9]|1[0-2])',
    h: '(?:1[0-2]|[1-9])',
    mm: '[0-5]\\d',
    m: '[0-5]?\\d',
    ss: '[0-5]\\d',
    s: '[0-5]?\\d',
    SSS: '\\d{3}',
    A: '(?:AM|PM|am|pm|오전|오후)',
    a: '(?:AM|PM|am|pm|오전|오후)',
    ZZ: '[+-]\\d{2}:?\\d{2}',
    Z: '[+-]\\d{2}:?\\d{2}',
};

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

let cachedStampFmt = null;
let cachedStampRe = null;

function buildStampRegex(fmt) {
    const trimmed = String(fmt || '').trim();
    if (!trimmed) return null;
    if (trimmed === cachedStampFmt) return cachedStampRe;

    const wrapped = trimmed.startsWith('[') && trimmed.endsWith(']') && trimmed.length > 2;
    const inner = wrapped ? trimmed.slice(1, -1) : trimmed;

    let hasToken = false;
    const body = inner.replace(STAMP_TOKEN_RE, (tok) => {
        if (tok.length > 2 && tok.startsWith('[') && tok.endsWith(']')) return escapeRegex(tok.slice(1, -1));
        if (STAMP_TOKEN_MAP[tok]) {
            hasToken = true;
            return STAMP_TOKEN_MAP[tok];
        }
        if (/^\s+$/.test(tok)) return '[ \\t]+';
        return escapeRegex(tok);
    });

    cachedStampFmt = trimmed;
    if (!hasToken) {
        cachedStampRe = null;
        return null;
    }

    const core = wrapped ? `\\[${body}\\]` : `(?:\\[${body}\\]|${body})`;
    cachedStampRe = new RegExp(`(?:^[ \\t]*${core}[ \\t]*(?:\\r?\\n|$)|${core}[ \\t]*)`, 'gm');
    return cachedStampRe;
}

function stripEchoedStamp(text, fmt) {
    const re = buildStampRegex(fmt);
    if (!re) return text;
    return text.replace(re, '').replace(/^\s*\r?\n/, '');
}

function onMessageReceived(messageId) {
    const s = getSettings();
    if (!isTargetEnabled() || !s.stamp || !s.stripEchoedStamp) return;

    const c = ctx();
    const msg = c.chat?.[messageId];
    if (!msg || msg.is_user || isExcluded(msg, s) || typeof msg.mes !== 'string') return;

    const cleaned = stripEchoedStamp(msg.mes, s.stampFormat);
    if (cleaned === msg.mes) return;

    msg.mes = cleaned;
    if (Array.isArray(msg.swipes) && typeof msg.swipe_id === 'number') {
        msg.swipes[msg.swipe_id] = cleaned;
    }
    if (typeof c.updateMessageBlock === 'function' && document.querySelector(`.mes[mesid="${messageId}"]`)) {
        c.updateMessageBlock(messageId, msg);
    }
    c.saveChat?.();
}

function nowVars(tpl, tz) {
    return tpl.includes('{{now}}')
        ? { now: toZonedMoment(getMoment()(), tz).format('YYYY-MM-DD dddd HH:mm') }
        : {};
}

function buildGapNote(chat, s, tz = '') {
    let last = null;
    let prev = null;
    for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i];
        if (isExcluded(m, s)) continue;
        if (!last) last = m;
        else {
            prev = m;
            break;
        }
    }
    if (!last) return '';

    if (last.is_user) {
        if (!prev || prev.is_user) return '';
        const from = getTime(prev);
        const to = getTime(last);
        if (!from || !to) return '';

        const gap = to.diff(from, 'seconds');
        if (gap < s.minGapSec) return '';
        return fillTemplate(s.tplUserDelay, {
            ...nowVars(s.tplUserDelay, tz),
            gap: formatGap(gap),
            char: prev.name,
        });
    }

    const from = getTime(last);
    if (!from) return '';

    const gap = getMoment()().diff(from, 'seconds');
    if (gap < s.minGapSec) return '';
    return fillTemplate(s.tplSelfContinuous, {
        ...nowVars(s.tplSelfContinuous, tz),
        gap: formatGap(gap),
        char: last.name,
    });
}

async function onGenerate(chat, _contextSize, _abort, type) {
    try {
        const s = getSettings();
        setNote('');
        setRealtime('');

        if (type === 'quiet' || type === 'impersonate') return;
        if (!chat?.length || !isTargetEnabled()) return;

        const tz = getTargetTimezone();
        if (s.realtime && s.realtimeTpl?.trim()) setRealtime(s.realtimeTpl, s, tz);
        if (s.stamp) addStamps(chat, s, tz);
        if (s.gapNotice && type !== 'continue') setNote(buildGapNote(chat, s, tz), s);
    } catch (err) {
        console.warn('[Tikitaka] prompt injection failed:', err);
    }
}

// SillyTavern manifest.json의 generate_interceptor 진입점
globalThis.tikitaka_onGenerate = onGenerate;


/* ---------- 5. 설정 UI ---------- */

const PANEL_HTML = `
<div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
        <b>Tikitaka</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
        <div class="tt-mod-head">
            <div class="tt-mod-head-text">
                <div class="tt-head" id="tt_head_title">Tikitaka</div>
                <small class="tt-desc" id="tt_head_desc">No character selected · Open a chat to toggle</small>
            </div>
            <label class="tt-switch" for="tt_target_enabled">
                <input type="checkbox" id="tt_target_enabled"><span class="tt-slider"></span>
            </label>
        </div>

        <div class="tt-body" id="tt_body">
            <fieldset class="tt-box">
                <legend><i class="fa-solid fa-hourglass-half"></i>Message Gap</legend>
                <div class="tt-item">
                    <div class="tt-opt tt-opt-row">
                        <label class="tt-opt-main" for="tt_gap">
                            <span class="tt-opt-title">Inject message time gap notice</span>
                        </label>
                        <span class="tt-head-btns">
                            <button type="button" class="tt-icon-btn" id="tt_gap_edit" title="Edit notice templates" aria-label="Edit notice templates" aria-expanded="false">
                                <i class="fa-solid fa-pencil"></i>
                            </button>
                            <label class="tt-switch" for="tt_gap">
                                <input type="checkbox" id="tt_gap"><span class="tt-slider"></span>
                            </label>
                        </span>
                    </div>
                    <small class="tt-desc">Injects a notice into the prompt showing how much time passed when a reply is delayed.</small>
                    <div class="tt-modes" id="tt_gap_sub">
                        <div class="tt-field tt-field-row">
                            <label class="tt-field-name" for="tt_min">Minimum gap</label>
                            <span class="tt-gap-input">
                                <input type="number" id="tt_min" class="text_pole" min="0" step="any">
                                <select id="tt_min_unit" class="text_pole" aria-label="Minimum gap unit">
                                    <option value="sec">sec</option>
                                    <option value="min">min</option>
                                    <option value="hour">hour</option>
                                    <option value="day">day</option>
                                </select>
                            </span>
                        </div>
                        <small class="tt-desc">No notice is injected if the gap is shorter than this. (0 = every turn)</small>

                        <div class="tt-pos-group">
                            <div role="radiogroup" aria-label="Injection position">
                                <label class="tt-radio">
                                    <input type="radio" name="tt_gap_pos" value="2">
                                    <span>Before Main Prompt / Story String</span>
                                </label>
                                <label class="tt-radio">
                                    <input type="radio" name="tt_gap_pos" value="0">
                                    <span>After Main Prompt / Story String</span>
                                </label>
                                <label class="tt-radio">
                                    <input type="radio" name="tt_gap_pos" value="1">
                                    <span>In-chat @ Depth</span>
                                </label>
                            </div>

                            <div class="tt-depth-row" id="tt_gap_depth_row">
                                <label class="tt-inline-field" for="tt_gap_depth">
                                    <span>Depth</span>
                                    <input type="number" id="tt_gap_depth" class="text_pole" min="0">
                                </label>
                                <label class="tt-inline-field" for="tt_gap_role">
                                    <span>as</span>
                                    <select id="tt_gap_role" class="text_pole">
                                        <option value="0">System</option>
                                        <option value="1">User</option>
                                        <option value="2">Assistant</option>
                                    </select>
                                </label>
                            </div>
                        </div>

                        <div class="tt-tpl-editor" id="tt_gap_editor" hidden>
                            <div class="tt-tpl-group" id="tt_tpl_user_item">
                                <div class="tt-head-row">
                                    <span>When you reply late</span>
                                    <span class="tt-head-btns">
                                        <button type="button" class="tt-icon-btn" id="tt_tpl_user_info_btn" title="Show info" aria-label="Show info" aria-expanded="false"><i class="fa-solid fa-circle-info"></i></button>
                                        <button type="button" class="tt-icon-btn" id="tt_tpl_user_reset" title="Reset" aria-label="Reset"><i class="fa-solid fa-rotate-left"></i></button>
                                    </span>
                                </div>
                                <small class="tt-desc" id="tt_tpl_user_info" hidden>Prompt injected when you reply after the minimum gap has passed.</small>
                                <textarea id="tt_tpl_user" class="text_pole" rows="3"></textarea>
                            </div>
                            <div class="tt-tpl-group" id="tt_tpl_self_item">
                                <div class="tt-head-row">
                                    <span>When you didn't reply</span>
                                    <span class="tt-head-btns">
                                        <button type="button" class="tt-icon-btn" id="tt_tpl_self_info_btn" title="Show info" aria-label="Show info" aria-expanded="false"><i class="fa-solid fa-circle-info"></i></button>
                                        <button type="button" class="tt-icon-btn" id="tt_tpl_self_reset" title="Reset" aria-label="Reset"><i class="fa-solid fa-rotate-left"></i></button>
                                    </span>
                                </div>
                                <small class="tt-desc" id="tt_tpl_self_info" hidden>Prompt injected when the character sends another message in a row without your reply.</small>
                                <textarea id="tt_tpl_self" class="text_pole" rows="4"></textarea>
                            </div>
                            <small class="tt-desc tt-vars">
                                Available variables:
                                <code>{{gap}}</code> elapsed time ·
                                <code>{{char}}</code> character name ·
                                <code>{{user}}</code> your name
                            </small>
                        </div>
                    </div>
                </div>
            </fieldset>

            <fieldset class="tt-box">
                <legend><i class="fa-solid fa-stopwatch"></i>Real-Time</legend>
                <div class="tt-item">
                    <div class="tt-opt tt-opt-row">
                        <label class="tt-opt-main" for="tt_rt">
                            <span class="tt-opt-title">Inject current time prompt</span>
                        </label>
                        <span class="tt-head-btns">
                            <button type="button" class="tt-icon-btn" id="tt_rt_edit" title="Edit prompt" aria-label="Edit prompt" aria-expanded="false">
                                <i class="fa-solid fa-pencil"></i>
                            </button>
                            <label class="tt-switch" for="tt_rt">
                                <input type="checkbox" id="tt_rt"><span class="tt-slider"></span>
                            </label>
                        </span>
                    </div>
                    <small class="tt-desc">Injects the current time into the prompt every turn so the AI stays aware of real time.</small>

                    <div class="tt-modes" id="tt_rt_sub">
                        <div role="radiogroup" aria-label="Injection position">
                            <label class="tt-radio">
                                <input type="radio" name="tt_rt_pos" value="2">
                                <span>Before Main Prompt / Story String</span>
                            </label>
                            <label class="tt-radio">
                                <input type="radio" name="tt_rt_pos" value="0">
                                <span>After Main Prompt / Story String</span>
                            </label>
                            <label class="tt-radio">
                                <input type="radio" name="tt_rt_pos" value="1">
                                <span>In-chat @ Depth</span>
                            </label>
                        </div>

                        <div class="tt-depth-row" id="tt_rt_depth_row">
                            <label class="tt-inline-field" for="tt_rt_depth">
                                <span>Depth</span>
                                <input type="number" id="tt_rt_depth" class="text_pole" min="0">
                            </label>
                            <label class="tt-inline-field" for="tt_rt_role">
                                <span>as</span>
                                <select id="tt_rt_role" class="text_pole">
                                    <option value="0">System</option>
                                    <option value="1">User</option>
                                    <option value="2">Assistant</option>
                                </select>
                            </label>
                        </div>

                        <div class="tt-tpl-editor" id="tt_rt_editor" hidden>
                            <div class="tt-head-row">
                                <span>Prompt to inject</span>
                                <span class="tt-head-btns">
                                    <button type="button" class="tt-icon-btn" id="tt_rt_reset" title="Reset" aria-label="Reset">
                                        <i class="fa-solid fa-rotate-left"></i>
                                    </button>
                                </span>
                            </div>
                            <textarea id="tt_rt_tpl" class="text_pole" rows="2"></textarea>
                            <small class="tt-desc tt-vars">
                                Available variables:
                                <code>{{time}}</code> time ·
                                <code>{{date}}</code> date ·
                                <code>{{weekday}}</code> weekday ·
                                <code>{{isotime}}</code> 24h ·
                                <code>{{isodate}}</code> YYYY-MM-DD ·
                                <code>{{timezone}}</code> timezone ·
                                <code>{{datetimeformat YYYY-MM-DD HH:mm}}</code> custom format
                            </small>
                        </div>
                    </div>
                </div>
                <div class="tt-item" id="tt_tz_item">
                    <div class="tt-opt tt-opt-row">
                        <label class="tt-opt-main" for="tt_tz_on">
                            <span class="tt-opt-title">Use a separate timezone for this character</span>
                        </label>
                        <span class="tt-head-btns">
                            <button type="button" class="tt-icon-btn" id="tt_tz_info_btn" title="Show info" aria-label="Show info" aria-expanded="false">
                                <i class="fa-solid fa-circle-info"></i>
                            </button>
                            <label class="tt-switch" for="tt_tz_on">
                                <input type="checkbox" id="tt_tz_on"><span class="tt-slider"></span>
                            </label>
                        </span>
                    </div>
                    <small class="tt-desc" id="tt_tz_info" hidden>When enabled, the selected timezone applies to this character only. DST is handled automatically, and timestamps and Message Gap times adjust to match.</small>
                    <div class="tt-modes" id="tt_tz_sub">
                        <label class="tt-field" for="tt_tz">
                            <span class="tt-field-name">Timezone</span>
                            <select id="tt_tz" class="text_pole"></select>
                        </label>
                        <small class="tt-desc" id="tt_tz_preview"></small>
                    </div>
                </div>
            </fieldset>

            <fieldset class="tt-box">
                <legend><i class="fa-solid fa-clock"></i>Prompt Timestamps</legend>
                <div class="tt-item">
                    <label class="tt-opt" for="tt_stamp">
                        <span class="tt-opt-title">Add timestamps to messages</span>
                        <span class="tt-switch"><input type="checkbox" id="tt_stamp"><span class="tt-slider"></span></span>
                    </label>
                    <small class="tt-desc">Prepends the date &amp; time to each message sent to the AI. (Alters outgoing prompt only)</small>
                    <div class="tt-modes" id="tt_stamp_sub">
                        <div class="tt-field">
                            <div class="tt-field-head">
                                <label class="tt-field-name" for="tt_fmt">Date &amp; time format</label>
                                <button type="button" class="tt-icon-btn" id="tt_fmt_info_btn" title="Show info" aria-label="Show info" aria-expanded="false">
                                    <i class="fa-solid fa-circle-info"></i>
                                </button>
                            </div>
                            <input type="text" id="tt_fmt" class="text_pole">
                        </div>
                        <small class="tt-desc" id="tt_fmt_info" hidden>Format added before each message. Default looks like <code>2026-11-28 Sat 14:30</code>. (YYYY=year, MM=month, DD=day, ddd=weekday, HH=hour, mm=min)</small>
                        <label class="tt-field tt-field-row" for="tt_n">
                            <span class="tt-field-name">Recent messages to stamp</span>
                            <input type="number" id="tt_n" class="text_pole" min="0">
                        </label>
                        <small class="tt-desc">0 = apply to all messages.</small>
                        <label class="tt-opt tt-sub-opt" for="tt_strip_stamp">
                            <span class="tt-opt-title">Auto-remove date &amp; time from AI replies</span>
                            <span class="tt-switch"><input type="checkbox" id="tt_strip_stamp"><span class="tt-slider"></span></span>
                        </label>
                        <small class="tt-desc">Automatically strips matching date &amp; time strings if the AI echoes them in new replies.</small>
                    </div>
                </div>
            </fieldset>
        </div>

        <fieldset class="tt-box tt-collapsible tt-collapsed">
            <legend class="tt-toggle" tabindex="0" role="button" aria-expanded="false">
                <i class="fa-solid fa-sliders"></i>Other Settings<i class="fa-solid fa-chevron-right tt-chevron"></i>
            </legend>
            <div class="tt-item">
                <label class="tt-opt" for="tt_default_on">
                    <span class="tt-opt-title">Default on for characters</span>
                    <span class="tt-switch"><input type="checkbox" id="tt_default_on"><span class="tt-slider"></span></span>
                </label>
                <small class="tt-desc">Applies Tikitaka automatically to characters you haven't toggled individually.</small>
            </div>
            <div class="tt-item">
                <label class="tt-opt" for="tt_default_group_on">
                    <span class="tt-opt-title">Default on for groups</span>
                    <span class="tt-switch"><input type="checkbox" id="tt_default_group_on"><span class="tt-slider"></span></span>
                </label>
                <small class="tt-desc">Applies Tikitaka automatically to groups you haven't toggled individually.</small>
            </div>
            <div class="tt-item">
                <label class="tt-opt" for="tt_ignore_slash">
                    <span class="tt-opt-title">Ignore slash command messages</span>
                    <span class="tt-switch"><input type="checkbox" id="tt_ignore_slash"><span class="tt-slider"></span></span>
                </label>
                <small class="tt-desc">Excludes messages created by slash commands (e.g. /sendas, /comment, /sys) from Message Gap, timestamps, and auto-removal.</small>
            </div>
            <small class="tt-desc tt-hint">Click to expand: default activation and slash command handling.</small>
        </fieldset>
        <div class="tt-note tt-desc">Tikitaka keeps your AI aware of real-time clock &amp; message intervals.</div>
    </div>
</div>`;

function setDisabled(box, off) {
    box.classList.toggle('tt-disabled', off);
    for (const f of box.querySelectorAll('input, textarea, select, button')) f.disabled = off;
}

function bindPanel(wrap) {
    const byId = (id) => wrap.querySelector(`#${id}`);
    let saveTimer = null;
    const flushSave = () => {
        if (saveTimer === null) return;
        clearTimeout(saveTimer);
        saveTimer = null;
        saveSettings();
    };
    const saveLater = () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(flushSave, 400);
    };
    window.addEventListener('pagehide', flushSave);

    const store = (key, value, deferred = false) => {
        getSettings()[key] = value;
        if (deferred) saveLater();
        else saveSettings();
    };

    const sync = () => {
        const s = getSettings();

        // 1. Message Gap
        byId('tt_gap_edit').disabled = !s.gapNotice;
        setDisabled(byId('tt_gap_sub'), !s.gapNotice);
        if (s.gapNotice) {
            setDisabled(byId('tt_gap_depth_row'), Number(s.gapPos) !== IN_CHAT);
        }

        // 2. Real-Time
        byId('tt_rt_edit').disabled = !s.realtime;
        setDisabled(byId('tt_rt_sub'), !s.realtime);
        if (s.realtime) {
            setDisabled(byId('tt_rt_depth_row'), Number(s.realtimePos) !== IN_CHAT);
        }

        // 3. Prompt Timestamps
        setDisabled(byId('tt_stamp_sub'), !s.stamp);
    };

    const bindCheck = (id, key) => {
        const input = byId(id);
        input.checked = !!getSettings()[key];
        input.addEventListener('change', () => {
            store(key, input.checked);
            sync();
        });
    };

    const bindValue = (id, key, isNumber = false) => {
        const input = byId(id);
        input.value = getSettings()[key];
        input.addEventListener('input', () => {
            store(key, isNumber ? Math.max(0, Math.floor(Number(input.value)) || 0) : input.value, true);
        });
    };

    const bindReset = (buttonId, inputId, key) => {
        byId(buttonId).addEventListener('click', () => {
            byId(inputId).value = DEFAULTS[key];
            store(key, DEFAULTS[key]);
        });
    };

    const bindPosRole = (radioName, posKey, roleId, roleKey) => {
        for (const radio of wrap.querySelectorAll(`input[name="${radioName}"]`)) {
            radio.checked = Number(radio.value) === Number(getSettings()[posKey]);
            radio.addEventListener('change', () => {
                if (!radio.checked) return;
                store(posKey, Number(radio.value));
                sync();
            });
        }
        const roleSelect = byId(roleId);
        roleSelect.value = String(getSettings()[roleKey]);
        roleSelect.addEventListener('change', () => {
            store(roleKey, Number(roleSelect.value));
        });
    };

    const bindEditorToggle = (btnId, editorId, focusId) => {
        const btn = byId(btnId);
        const editor = byId(editorId);
        btn.addEventListener('click', () => {
            const open = editor.hidden;
            editor.hidden = !open;
            btn.setAttribute('aria-expanded', String(open));
            btn.classList.toggle('tt-edit-active', open);
            if (open && focusId) byId(focusId).focus();
        });
    };

    /* --- 1. Message Gap --- */
    bindCheck('tt_gap', 'gapNotice');
    bindEditorToggle('tt_gap_edit', 'tt_gap_editor', 'tt_tpl_user');

    const GAP_UNIT_MULT = { sec: 1, min: 60, hour: 3600, day: 86400 };
    const minInput = byId('tt_min');
    const minUnit = byId('tt_min_unit');
    const initUnit = GAP_UNIT_MULT[getSettings().minGapUnit] ? getSettings().minGapUnit : 'sec';
    minUnit.value = initUnit;
    minInput.value = Number((getSettings().minGapSec / GAP_UNIT_MULT[initUnit]).toFixed(2));

    const saveMinGap = () => {
        const mult = GAP_UNIT_MULT[minUnit.value] || 1;
        const val = Math.max(0, Number(minInput.value) || 0);
        const s = getSettings();
        s.minGapUnit = minUnit.value;
        s.minGapSec = Math.round(val * mult);
        saveLater();
    };
    minInput.addEventListener('input', saveMinGap);
    minUnit.addEventListener('change', saveMinGap);

    bindPosRole('tt_gap_pos', 'gapPos', 'tt_gap_role', 'gapRole');
    bindValue('tt_gap_depth', 'gapDepth', true);
    bindValue('tt_tpl_user', 'tplUserDelay');
    bindValue('tt_tpl_self', 'tplSelfContinuous');
    bindReset('tt_tpl_user_reset', 'tt_tpl_user', 'tplUserDelay');
    bindReset('tt_tpl_self_reset', 'tt_tpl_self', 'tplSelfContinuous');
    bindEditorToggle('tt_tpl_user_info_btn', 'tt_tpl_user_info');
    bindEditorToggle('tt_tpl_self_info_btn', 'tt_tpl_self_info');

    /* --- 2. Real-Time --- */
    bindCheck('tt_rt', 'realtime');
    bindEditorToggle('tt_rt_edit', 'tt_rt_editor', 'tt_rt_tpl');
    bindPosRole('tt_rt_pos', 'realtimePos', 'tt_rt_role', 'realtimeRole');
    bindValue('tt_rt_depth', 'realtimeDepth', true);
    bindValue('tt_rt_tpl', 'realtimeTpl');
    bindReset('tt_rt_reset', 'tt_rt_tpl', 'realtimeTpl');

    bindEditorToggle('tt_tz_info_btn', 'tt_tz_info');
    const tzOn = byId('tt_tz_on');
    const tzSub = byId('tt_tz_sub');
    const tzSelect = byId('tt_tz');
    const tzPreview = byId('tt_tz_preview');

    const frag = document.createDocumentFragment();
    for (const [tz, label] of COMMON_TIMEZONES) {
        const opt = document.createElement('option');
        opt.value = tz;
        opt.textContent = label;
        frag.append(opt);
    }
    tzSelect.replaceChildren(frag);

    const refreshTzUI = (target = getTarget()) => {
        const cfg = getTargetTzConfig(target);
        const tz = cfg.tz || COMMON_TIMEZONES[0][0];
        if (!Array.from(tzSelect.options).some((o) => o.value === tz)) {
            const extra = document.createElement('option');
            extra.value = tz;
            extra.textContent = tz;
            tzSelect.append(extra);
        }
        tzOn.disabled = !target;
        tzOn.checked = !!target && cfg.enabled;
        tzSelect.value = tz;
        setDisabled(tzSub, !target || !cfg.enabled);
        tzPreview.textContent = formatTzPreview(cfg.enabled ? tz : '');
    };

    tzOn.addEventListener('change', () => {
        const target = getTarget();
        if (!target) return;
        setTargetTzConfig(target, { enabled: tzOn.checked, tz: tzSelect.value });
        refreshTzUI(target);
    });

    tzSelect.addEventListener('change', () => {
        const target = getTarget();
        if (!target) return;
        setTargetTzConfig(target, { tz: tzSelect.value });
        refreshTzUI(target);
    });

    /* --- 3. Prompt Timestamps --- */
    bindCheck('tt_stamp', 'stamp');
    bindValue('tt_fmt', 'stampFormat');
    bindEditorToggle('tt_fmt_info_btn', 'tt_fmt_info');
    bindValue('tt_n', 'stampLastN', true);
    bindCheck('tt_strip_stamp', 'stripEchoedStamp');

    /* --- 4. Other Settings --- */
    for (const [id, key] of [
        ['tt_default_on', 'defaultEnabled'],
        ['tt_default_group_on', 'defaultEnabledGroup'],
    ]) {
        const el = byId(id);
        el.checked = !!getSettings()[key];
        el.addEventListener('change', () => {
            store(key, el.checked);
            refreshTarget();
        });
    }
    bindCheck('tt_ignore_slash', 'ignoreSlashCommands');

    for (const box of wrap.querySelectorAll('.tt-collapsible')) {
        const head = box.querySelector('.tt-toggle');
        const toggle = () => {
            const collapsed = box.classList.toggle('tt-collapsed');
            head.setAttribute('aria-expanded', String(!collapsed));
        };
        head.addEventListener('click', toggle);
        head.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            toggle();
        });
        box.querySelector('.tt-hint')?.addEventListener('click', toggle);
    }

    /* --- 상단 타겟 헤더 연결 --- */
    const headTitle = byId('tt_head_title');
    const headDesc = byId('tt_head_desc');
    const headSwitch = byId('tt_target_enabled');
    const body = byId('tt_body');

    const refreshTarget = () => {
        const target = getTarget();
        refreshTzUI(target);

        const on = isTargetEnabled(target);
        headSwitch.disabled = !target;
        headSwitch.checked = on;
        wrap.querySelector('.tt-mod-head')?.classList.toggle('tt-off', !on);
        body.classList.toggle('tt-off', !on);
        body.inert = !on;

        headTitle.textContent = target ? `Tikitaka :: ${target.name}` : 'Tikitaka';
        headDesc.textContent = target
            ? `Settings for real-time tikitaka (applies to this ${target.isGroup ? 'group' : 'character'} only)`
            : 'No character selected · Open a chat to toggle';
    };

    headSwitch.addEventListener('change', () => {
        const target = getTarget();
        if (!target) return;
        setTargetEnabled(target, headSwitch.checked);
        refreshTarget();
    });

    const c = ctx();
    const chatChanged = c.event_types?.CHAT_CHANGED ?? c.eventTypes?.CHAT_CHANGED ?? 'chat_id_changed';
    const appReady = c.event_types?.APP_READY ?? c.eventTypes?.APP_READY ?? 'app_ready';
    c.eventSource?.on(chatChanged, refreshTarget);
    c.eventSource?.on(appReady, refreshTarget);

    // 드로어를 열 때마다 시간대 미리보기/타겟 상태 최신화
    wrap.querySelector('.inline-drawer-toggle')?.addEventListener('click', refreshTarget);

    refreshTarget();
    sync();
}

function buildPanel() {
    const host =
        document.getElementById('extensions_settings2') ||
        document.getElementById('extensions_settings');
    if (!host || document.getElementById('tikitaka-settings')) return;

    const wrap = document.createElement('div');
    wrap.id = 'tikitaka-settings';
    wrap.innerHTML = PANEL_HTML;
    host.append(wrap);

    bindPanel(wrap);
}


/* ---------- 시작 ---------- */

let initialized = false;

function init() {
    if (initialized) return;
    initialized = true;

    buildPanel();
    const c = ctx();
    const msgReceived = c.event_types?.MESSAGE_RECEIVED ?? c.eventTypes?.MESSAGE_RECEIVED ?? 'message_received';
    c.eventSource?.on(msgReceived, onMessageReceived);
}

if (typeof jQuery === 'function') {
    jQuery(() => init());
} else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
