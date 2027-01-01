/**
 * The admin store's Lua scripts. Each write, delete, sweep and read is one `EVAL`, so it is atomic
 * and one round trip. Every script starts with ARGV[1] = key prefix, ARGV[2] = now (epoch ms) and
 * ARGV[3] = the records' time to live in ms: `admin.retentionDays` for a write, as core passes it,
 * and 0 for the other scripts, which keep the one the conversation's latest write stored.
 *
 * Keys, under the prefix (`<p>`), with `<h>` the SHA-1 of a conversation ID, `<n>` a UTC day number
 * (days since 1970-01-01), `<src>` `chat` or `console`, `<bk>` the URI-encoded bot name and `<vk>`
 * the URI-encoded prompt version (ADR-0039). No key name holds a conversation ID, a visitor or any
 * content, only the owner's own labels:
 * - `<p>c:<h>`: the conversation's summary (hash), kept at write time. `vk` is its prompt version:
 *   its first turn's, else `iv`, the version of the record written to it first (kept through
 *   sweeps; Postgres takes its earliest remaining record's, a rare difference).
 * - `<p>c:<h>:t`: its turns, `at` → `input cachedInput cacheWrite output reasoning vk` (counters and
 *   the version only; a turn written before 0.8 has no `vk` and reads as `default`).
 * - `<p>c:<h>:r`: its ratings, item ID → `at␟rating␟bk␟src␟row␟vk␟json` (before 0.8 without `vk`,
 *   see `ratingParts`).
 * - `<p>c:<h>:x`: its transcripts, `at␟itemId` → JSON.
 * - `<p>rec`: conversations by their oldest record's time, for `sweep`.
 * - `<p>i:<src>:<n>:<t|l|d>[:<bk>[:<vk>]]`: conversations by the day they started on, scored by
 *   tokens (`t`, negated), by latest activity (`l`, negated), or with a 👎 (`d`).
 * - `<p>q:<src>:<n>:<all|up|down>[:<bk>[:<vk>]]`: ratings by day, scored by time (negated).
 * - `<p>d:<n>`: the day's daily rows (hash of counters, no conversation or visitor). A field is a
 *   JSON key, `["t",src,bot,model,version]` or `["b",src,bot,version]`, then `␟` and the metric.
 *   Fields written before 0.8 have no version and read as `default`.
 * - `<p>days`: the days that have daily rows, for `sweep`.
 * - `<p>live`: the list of live chats (ADR-0055), a hash with one field per conversation, `<h>` →
 *   `state␟openedAt␟activityAt␟bk␟target␟by␟id`. The target and the conversation ID are
 *   URI-encoded, and `by` is `=` and the URI-encoded name, or empty without one. No message text.
 * - `<p>live:attend`: who takes chats (hash), the console's pseudonym → `until␟bots`, with `bots`
 *   empty for every bot, else `=` and their `bk` joined by `,`.
 * - `<p>live:m:<h>`: a deleted conversation's mark, and `<p>live:m:<h>:<k>` a removed chat's, with
 *   `<k>` the SHA-1 of `[conversationId, target]` as JSON. Each keeps a late write out for an hour.
 * - `<p>live:settings`: each bot's live chat settings (ADR-0057), a hash with one field per bot,
 *   `<bk>` → `version␟json`. Configuration, not records: it never expires, and delete and sweep
 *   leave it. No visitor's data.
 *
 * The per-version indexes hold records written from 0.8 on: a conversation recorded before has no
 * version until a later record refreshes it, and a rating before 0.8 has none.
 *
 * Conversation keys expire `ttl` after the conversation's latest record (the summary keeps it as
 * `ttl`, for a sweep's refresh; 400 days for a conversation written without one), and indexes no earlier
 * than their entries; daily rows 400 days after their day. Reads skip, and remove, index entries
 * whose conversation expired. `sweep` is the precise retention; the TTLs are the backstop. The list
 * of live chats expires no earlier than `ttl` after its latest entry's activity, and `<p>live:attend`
 * with its latest `until`. A conversation whose records all go keeps its live chat entry.
 *
 * Strings in replies start with `~`, so a client that parses JSON in replies (`@upstash/redis` by
 * default) hands them back unchanged; numbers are integer replies.
 */

const PRELUDE = `
local P, NOW, TTL = ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3])
local DAY = 86400000
local LONGEST = 400 * DAY
local SEP = '\\31'
local MAXLAST = 9999999999999
-- The list of live chats (ADR-0055), its attends, and how long a mark keeps a late write out.
local LIVE, ATTEND = P .. 'live', P .. 'live:attend'
local MARK_MS = 3600000

local function dayOf(at) return tostring(math.floor(at / DAY)) end

-- The first n - 1 fields of s split at SEP, and the rest as the last one.
local function split(s, n)
  local parts, pos = {}, 1
  for _ = 1, n - 1 do
    local i = string.find(s, SEP, pos, true)
    if not i then return nil end
    parts[#parts + 1] = string.sub(s, pos, i - 1)
    pos = i + 1
  end
  parts[#parts + 1] = string.sub(s, pos)
  return parts
end

-- Moves a key's expiry to target, never earlier.
local function extend(key, target)
  local cur = redis.call('PTTL', key)
  if cur == -2 then return end
  if cur == -1 or NOW + cur < target then redis.call('PEXPIREAT', key, tostring(target)) end
end

-- A rating's stored value as { at, rating, bk, src, row, vk, json }. One written before 0.8 has
-- no vk (six parts) and gets ''. JSON never holds SEP raw, so the part count tells them apart.
local function ratingParts(s)
  local p = split(s, 7)
  if p then return p end
  p = split(s, 6)
  if not p then return nil end
  return { p[1], p[2], p[3], p[4], p[5], '', p[6] }
end

-- vk is false or '' for a conversation or rating without a version: no per-version key.
local function convKeys(src, day, bk, o, vk)
  local base = P .. 'i:' .. src .. ':' .. day .. ':' .. o
  local keys = { base, base .. ':' .. bk }
  if vk and vk ~= '' then keys[3] = base .. ':' .. bk .. ':' .. vk end
  return keys
end

local function ratingKeys(src, day, bk, rating, vk)
  local base = P .. 'q:' .. src .. ':' .. day .. ':'
  local keys = { base .. 'all', base .. 'all:' .. bk, base .. rating, base .. rating .. ':' .. bk }
  if vk and vk ~= '' then
    keys[5] = base .. 'all:' .. bk .. ':' .. vk
    keys[6] = base .. rating .. ':' .. bk .. ':' .. vk
  end
  return keys
end

local function unindexConversation(S)
  local meta = redis.call('HMGET', S, 'bk', 'src', 'm', 'd', 'vk')
  if not meta[3] then return end
  for _, o in ipairs({ 't', 'l', 'd' }) do
    for _, k in ipairs(convKeys(meta[2], meta[4], meta[1], o, meta[5])) do
      redis.call('ZREM', k, meta[3])
    end
  end
  redis.call('HDEL', S, 'm', 'd', 'vk')
end

local function unindexRating(h, item, p)
  for _, k in ipairs(ratingKeys(p[4], dayOf(tonumber(p[1])), p[3], p[2], p[6])) do
    redis.call('ZREM', k, h .. '|' .. item)
  end
end

local function drop(h)
  local S = P .. 'c:' .. h
  unindexConversation(S)
  local rv = redis.call('HGETALL', S .. ':r')
  for i = 1, #rv, 2 do
    local p = ratingParts(rv[i + 1])
    if p then unindexRating(h, rv[i], p) end
  end
  redis.call('DEL', S, S .. ':t', S .. ':r', S .. ':x')
  redis.call('ZREM', P .. 'rec', h)
end

-- Recomputes the conversation's summary and index entries from its records.
local function refresh(h)
  local S = P .. 'c:' .. h
  local T, R, X = S .. ':t', S .. ':r', S .. ':x'
  local first, last, n = nil, nil, 0
  local function seen(at)
    n = n + 1
    if not first or at < first then first = at end
    if not last or at > last then last = at end
  end
  local turns, u = 0, { 0, 0, 0, 0, 0 }
  -- The version of the first turn; a turn written before 0.8 has none and was the default.
  local firstTurn, vk = nil, nil
  local tv = redis.call('HGETALL', T)
  for i = 1, #tv, 2 do
    local at = tonumber(tv[i])
    seen(at)
    turns = turns + 1
    local j, tvk = 1, nil
    for x in string.gmatch(tv[i + 1], '%S+') do
      if j <= 5 then u[j] = u[j] + tonumber(x) else tvk = x end
      j = j + 1
    end
    if not firstTurn or at < firstTurn then firstTurn, vk = at, tvk or 'default' end
  end
  -- Without turns, the version of its first record, if written from 0.8 on.
  if not vk then vk = redis.call('HGET', S, 'iv') end
  local up, down, ratings = 0, 0, {}
  local rv = redis.call('HVALS', R)
  for i = 1, #rv do
    local p = ratingParts(rv[i])
    if p then
      seen(tonumber(p[1]))
      if p[2] == 'up' then up = up + 1 else down = down + 1 end
      ratings[#ratings + 1] = p
    end
  end
  local tx = 0
  local xk = redis.call('HKEYS', X)
  for i = 1, #xk do
    local p = split(xk[i], 2)
    if p then
      seen(tonumber(p[1]))
      tx = tx + 1
    end
  end
  local ttl = TTL
  if ttl <= 0 then ttl = tonumber(redis.call('HGET', S, 'ttl')) or LONGEST end
  local target = n > 0 and last + ttl or 0
  if n == 0 or target <= NOW then
    drop(h)
    return
  end
  unindexConversation(S)
  local meta = redis.call('HMGET', S, 'bk', 'src')
  local bk, src = meta[1], meta[2]
  local ls = tostring(MAXLAST - last)
  local m = string.rep('0', 13 - #ls) .. ls .. '|' .. h
  local d = dayOf(first)
  redis.call('HSET', S, 'first', tostring(first), 'last', tostring(last), 'turns', turns,
    'i', u[1], 'ci', u[2], 'cw', u[3], 'o', u[4], 'r', u[5], 'up', up, 'down', down, 'tx', tx,
    'm', m, 'd', d, 'ttl', tostring(ttl))
  if vk then redis.call('HSET', S, 'vk', vk) end
  local function put(o, score)
    for _, k in ipairs(convKeys(src, d, bk, o, vk)) do
      redis.call('ZADD', k, score, m)
      extend(k, target)
    end
  end
  put('t', -(u[1] + u[4]))
  put('l', -last)
  if down > 0 then put('d', 0) end
  for _, p in ipairs(ratings) do
    for _, k in ipairs(ratingKeys(p[4], dayOf(tonumber(p[1])), p[3], p[2], p[6])) do
      extend(k, target)
    end
  end
  redis.call('ZADD', P .. 'rec', tostring(first), h)
  for _, k in ipairs({ S, T, R, X }) do redis.call('PEXPIREAT', k, tostring(target)) end
end

-- The conversation's fixed fields, set by its first record (iv: that record's version).
local function init(S, id, bot, bk, visitor, src, vk)
  redis.call('HSETNX', S, 'id', id)
  redis.call('HSETNX', S, 'bot', bot)
  redis.call('HSETNX', S, 'bk', bk)
  redis.call('HSETNX', S, 'vis', visitor)
  redis.call('HSETNX', S, 'src', src)
  redis.call('HSETNX', S, 'iv', vk)
end

-- Adds to the day's rows: field and increment pairs from ARGV[from] on.
local function daily(day, target, from)
  local D = P .. 'd:' .. day
  if tonumber(target) <= NOW then return end
  for i = from, #ARGV, 2 do redis.call('HINCRBY', D, ARGV[i], ARGV[i + 1]) end
  redis.call('ZADD', P .. 'days', day, day)
  redis.call('PEXPIREAT', D, target)
end
`;

/**
 * ARGV: h, id, bot, bk, visitor, src, vk, at, usage and vk, day, day expiry, then field/increment
 * pairs.
 */
export const TURN_SCRIPT: string = `${PRELUDE}
local h = ARGV[4]
local S = P .. 'c:' .. h
if redis.call('HEXISTS', S .. ':t', ARGV[11]) == 1 then return 0 end
init(S, ARGV[5], ARGV[6], ARGV[7], ARGV[8], ARGV[9], ARGV[10])
redis.call('HSET', S .. ':t', ARGV[11], ARGV[12])
daily(ARGV[13], ARGV[14], 15)
refresh(h)
return 1
`;

/**
 * ARGV: h, id, bot, bk, visitor, src, vk, item ID, at, rating (empty to remove), stored value, day,
 * day expiry, the bot row's field prefix.
 */
export const RATING_SCRIPT: string = `${PRELUDE}
local h, item = ARGV[4], ARGV[11]
local S = P .. 'c:' .. h
local R = S .. ':r'
local old = redis.call('HGET', R, item)
if old then
  local p = ratingParts(old)
  if p then
    local D = P .. 'd:' .. dayOf(tonumber(p[1]))
    if redis.call('EXISTS', D) == 1 then redis.call('HINCRBY', D, p[5] .. SEP .. p[2], -1) end
    unindexRating(h, item, p)
  end
  redis.call('HDEL', R, item)
end
local rating = ARGV[13]
if rating ~= '' then
  init(S, ARGV[5], ARGV[6], ARGV[7], ARGV[8], ARGV[9], ARGV[10])
  redis.call('HSET', R, item, ARGV[14])
  local D = P .. 'd:' .. ARGV[15]
  if tonumber(ARGV[16]) > NOW then
    redis.call('HINCRBY', D, ARGV[17] .. SEP .. rating, 1)
    redis.call('ZADD', P .. 'days', ARGV[15], ARGV[15])
    redis.call('PEXPIREAT', D, ARGV[16])
  end
  for _, k in ipairs(ratingKeys(ARGV[9], ARGV[15], ARGV[7], rating, ARGV[10])) do
    redis.call('ZADD', k, -tonumber(ARGV[12]), h .. '|' .. item)
  end
end
refresh(h)
return 1
`;

/** ARGV: h, id, bot, bk, visitor, src, vk, field (`at␟itemId`), JSON. */
export const TRANSCRIPT_SCRIPT: string = `${PRELUDE}
local h = ARGV[4]
local S = P .. 'c:' .. h
init(S, ARGV[5], ARGV[6], ARGV[7], ARGV[8], ARGV[9], ARGV[10])
redis.call('HSET', S .. ':x', ARGV[11], ARGV[12])
refresh(h)
return 1
`;

/** ARGV: day, day expiry, field. */
export const COUNT_SCRIPT: string = `${PRELUDE}
daily(ARGV[4], ARGV[5], 6)
return 1
`;

/** ARGV: h. The transcript values, unsorted. */
export const TRANSCRIPT_READ_SCRIPT: string = `${PRELUDE}
local values = redis.call('HVALS', P .. 'c:' .. ARGV[4] .. ':x')
local out = {}
for i = 1, #values do out[i] = '~' .. values[i] end
return out
`;

/**
 * ARGV: h. Also deletes the live chat entry and marks the conversation, here and not in `drop`,
 * which a sweep's `refresh` calls too: an open chat outlives its conversation's records.
 */
export const DELETE_SCRIPT: string = `${PRELUDE}
drop(ARGV[4])
redis.call('HDEL', LIVE, ARGV[4])
redis.call('SET', LIVE .. ':m:' .. ARGV[4], '1', 'PX', MARK_MS)
return 1
`;

/**
 * ARGV: h, the chat's mark `<k>`, state, openedAt, activityAt, bk, target, by, id (each as stored,
 * see the list of keys). Writes the chat unless a mark holds, merging it into an entry with the
 * same target, or replacing one with another target that opened earlier. Then keeps the newest 200
 * missed chats of the entry's bot. Resolves to 1 when it wrote.
 */
export const LIVE_PUT_SCRIPT: string = `${PRELUDE}
local h = ARGV[4]
local state, opened, activity = ARGV[6], ARGV[7], ARGV[8]
local bk, tk, by, id = ARGV[9], ARGV[10], ARGV[11], ARGV[12]
local expiry = math.min(tonumber(activity) + TTL, MAXLAST)
-- Past its retention already, as a record would be.
if expiry <= NOW then return 0 end
local mark = LIVE .. ':m:' .. h
if redis.call('EXISTS', mark) == 1 or redis.call('EXISTS', mark .. ':' .. ARGV[5]) == 1 then
  return 0
end
local RANK = { waiting = 1, live = 2, missed = 3 }
local old = redis.call('HGET', LIVE, h)
local o = old and split(old, 7)
if o and o[5] == tk then
  if RANK[state] <= (RANK[o[1]] or 0) then state = o[1] end
  if by == '' or tonumber(activity) < tonumber(o[3]) then by = o[6] end
  if tonumber(o[3]) > tonumber(activity) then activity = o[3] end
  opened, bk, id = o[2], o[4], o[7]
elseif o and tonumber(opened) <= tonumber(o[2]) then
  return 0
end
redis.call('HSET', LIVE, h, table.concat({ state, opened, activity, bk, tk, by, id }, SEP))
extend(LIVE, expiry)
if state == 'missed' then
  local all, missed = redis.call('HGETALL', LIVE), {}
  for i = 1, #all, 2 do
    local e = split(all[i + 1], 7)
    if e and e[1] == 'missed' and e[4] == bk then missed[#missed + 1] = { all[i], tonumber(e[2]) } end
  end
  if #missed > 200 then
    table.sort(missed, function(a, b)
      if a[2] ~= b[2] then return a[2] > b[2] end
      return a[1] > b[1]
    end)
    for i = 201, #missed do redis.call('HDEL', LIVE, missed[i][1]) end
  end
end
return 1
`;

/** ARGV: h, the chat's mark `<k>`, target. Deletes the entry when it has that target, and marks the chat. */
export const LIVE_REMOVE_SCRIPT: string = `${PRELUDE}
local old = redis.call('HGET', LIVE, ARGV[4])
local o = old and split(old, 7)
if o and o[5] == ARGV[6] then redis.call('HDEL', LIVE, ARGV[4]) end
redis.call('SET', LIVE .. ':m:' .. ARGV[4] .. ':' .. ARGV[5], '1', 'PX', MARK_MS)
return 1
`;

/**
 * ARGV: limit, then the bots' bk, none for every bot. The stored values: open chats first, the
 * oldest at the top, then missed ones, the newest first.
 */
export const LIVE_LIST_SCRIPT: string = `${PRELUDE}
local limit = tonumber(ARGV[4])
local wanted = nil
if #ARGV > 4 then
  wanted = {}
  for i = 5, #ARGV do wanted[ARGV[i]] = true end
end
local all, items = redis.call('HGETALL', LIVE), {}
for i = 1, #all, 2 do
  local e = split(all[i + 1], 7)
  if e and (not wanted or wanted[e[4]]) then
    items[#items + 1] = { all[i + 1], e[1] == 'missed', tonumber(e[2]), all[i] }
  end
end
table.sort(items, function(a, b)
  if a[2] ~= b[2] then return b[2] end
  if a[3] ~= b[3] then
    if a[2] then return a[3] > b[3] end
    return a[3] < b[3]
  end
  return a[4] < b[4]
end)
local out = {}
for i = 1, math.min(limit, #items) do out[i] = '~' .. items[i][1] end
return out
`;

/**
 * ARGV: who, until, bots (empty for every bot, else `=` and their bk joined by `,`). Deletes
 * expired attends, then replaces who's, or ends it when `until` has passed.
 */
export const LIVE_ATTEND_SCRIPT: string = `${PRELUDE}
local untilAt = tonumber(ARGV[5])
local all = redis.call('HGETALL', ATTEND)
for i = 1, #all, 2 do
  local a = split(all[i + 1], 2)
  if not a or tonumber(a[1]) <= NOW then redis.call('HDEL', ATTEND, all[i]) end
end
if untilAt > NOW then
  redis.call('HSET', ATTEND, ARGV[4], ARGV[5] .. SEP .. ARGV[6])
  extend(ATTEND, untilAt)
else
  redis.call('HDEL', ATTEND, ARGV[4])
end
return 1
`;

/** ARGV: bk. Resolves to [attended (1 or 0), the bot's open chats]. */
export const LIVE_DESK_SCRIPT: string = `${PRELUDE}
local bk, open, attended = ARGV[4], 0, 0
local all = redis.call('HGETALL', LIVE)
for i = 1, #all, 2 do
  local e = split(all[i + 1], 7)
  if e and e[4] == bk and e[1] ~= 'missed' then open = open + 1 end
end
local attends = redis.call('HGETALL', ATTEND)
for i = 1, #attends, 2 do
  local a = split(attends[i + 1], 2)
  if a and tonumber(a[1]) > NOW then
    if a[2] == '' then attended = 1 end
    for b in string.gmatch(string.sub(a[2], 2), '[^,]+') do
      if b == bk then attended = 1 end
    end
  end
end
return { attended, open }
`;

/**
 * The settings' scripts take the same first three ARGV but share none of the records' helpers, so
 * none of them can set an expiry on the hash.
 */
const SETTINGS_PRELUDE = `
local SETTINGS, SEP = ARGV[1] .. 'live:settings', '\\31'
`;

/** ARGV: the bots' bk. Resolves to each bot's stored value, or 0 for a bot never written. */
export const LIVE_SETTINGS_GET_SCRIPT: string = `${SETTINGS_PRELUDE}
local out = {}
if #ARGV < 4 then return out end
local values = redis.call('HMGET', SETTINGS, unpack(ARGV, 4))
for i = 1, #ARGV - 3 do
  if values[i] then out[i] = '~' .. values[i] else out[i] = 0 end
end
return out
`;

/**
 * ARGV: bk, the expected version, the fields as JSON. Writes `version␟json` with the next version
 * when the stored version is the expected one, 0 for a bot never written. Resolves to
 * `[1, value]` when it wrote, else `[0, value]` with the stored value, or `[0]` without one.
 */
export const LIVE_SETTINGS_PUT_SCRIPT: string = `${SETTINGS_PRELUDE}
local old = redis.call('HGET', SETTINGS, ARGV[4])
local current = 0
if old then
  local i = string.find(old, SEP, 1, true)
  current = i and tonumber(string.sub(old, 1, i - 1)) or -1
end
if current ~= tonumber(ARGV[5]) then
  if old then return { 0, '~' .. old } end
  return { 0 }
end
local value = string.format('%d', current + 1) .. SEP .. ARGV[6]
redis.call('HSET', SETTINGS, ARGV[4], value)
return { 1, '~' .. value }
`;

/** ARGV: records before (ms), days before (day number), limit. Resolves to how many it deleted. */
export const SWEEP_SCRIPT: string = `${PRELUDE}
local before, limit = tonumber(ARGV[4]), tonumber(ARGV[6])
local deleted = 0

-- The list of live chats first: entries without activity since \`before\`, then expired attends.
-- Marks expire on their own.
local function sweepFields(key, n, expired)
  local all = redis.call('HGETALL', key)
  for i = 1, #all, 2 do
    if deleted >= limit then return end
    local parts = split(all[i + 1], n)
    if parts and expired(parts) then
      redis.call('HDEL', key, all[i])
      deleted = deleted + 1
    end
  end
end
sweepFields(LIVE, 7, function(e) return tonumber(e[3]) < before end)
sweepFields(ATTEND, 2, function(a) return tonumber(a[1]) <= NOW end)

-- Deletes up to n of the conversation's records written before \`before\`.
local function purge(h, n)
  local S = P .. 'c:' .. h
  local T, R, X = S .. ':t', S .. ':r', S .. ':x'
  local del = 0
  local tk = redis.call('HKEYS', T)
  for i = 1, #tk do
    if del < n and tonumber(tk[i]) < before then
      redis.call('HDEL', T, tk[i])
      del = del + 1
    end
  end
  local rv = redis.call('HGETALL', R)
  for i = 1, #rv, 2 do
    local p = ratingParts(rv[i + 1])
    if del < n and p and tonumber(p[1]) < before then
      unindexRating(h, rv[i], p)
      redis.call('HDEL', R, rv[i])
      del = del + 1
    end
  end
  local xk = redis.call('HKEYS', X)
  for i = 1, #xk do
    local p = split(xk[i], 2)
    if del < n and p and tonumber(p[1]) < before then
      redis.call('HDEL', X, xk[i])
      del = del + 1
    end
  end
  refresh(h)
  return del
end

for _ = 1, 1000 do
  if deleted >= limit then break end
  local nextH = redis.call('ZRANGEBYSCORE', P .. 'rec', '-inf', '(' .. ARGV[4], 'LIMIT', 0, 1)
  if #nextH == 0 then break end
  local got = purge(nextH[1], limit - deleted)
  if got == 0 then
    -- An entry whose conversation expired: removing it is the deletion.
    redis.call('ZREM', P .. 'rec', nextH[1])
    got = 1
  end
  deleted = deleted + got
end
if deleted < limit then
  local days = redis.call('ZRANGEBYSCORE', P .. 'days', '-inf', '(' .. ARGV[5], 'LIMIT', 0, limit - deleted)
  for i = 1, #days do
    redis.call('DEL', P .. 'd:' .. days[i])
    redis.call('ZREM', P .. 'days', days[i])
    deleted = deleted + 1
  end
end
return deleted
`;

/** ARGV: day numbers. For each day that has rows: the day, then its fields and counters. */
export const DAYS_SCRIPT: string = `${PRELUDE}
local out = {}
for i = 4, #ARGV do
  local fields = redis.call('HGETALL', P .. 'd:' .. ARGV[i])
  if #fields > 0 then
    local row = { tonumber(ARGV[i]) }
    for j = 1, #fields, 2 do
      row[#row + 1] = '~' .. fields[j]
      row[#row + 1] = tonumber(fields[j + 1])
    end
    out[#out + 1] = row
  end
end
return out
`;

/**
 * A page of conversations (mode `c`) or ratings (mode `r`) from the union of the index keys, keyset
 * paged by (score, member). ARGV: mode, temporary key, number of union keys, number of 👎 keys,
 * limit, cursor score, cursor member (empty for the first page), then the keys. Resolves to
 * `[more, last score, last member, ...items]`.
 */
export const LIST_SCRIPT: string = `${PRELUDE}
local mode, tmp = ARGV[4], ARGV[5]
local nu, nd, limit = tonumber(ARGV[6]), tonumber(ARGV[7]), tonumber(ARGV[8])
local union, downs = {}, {}
for i = 1, nu do union[i] = ARGV[10 + i] end
for i = 1, nd do downs[i] = ARGV[10 + nu + i] end
redis.call('ZUNIONSTORE', tmp, nu, unpack(union))
if nd > 0 then
  local tmpd = tmp .. ':d'
  redis.call('ZUNIONSTORE', tmpd, nd, unpack(downs))
  redis.call('ZINTERSTORE', tmp, 2, tmp, tmpd, 'WEIGHTS', 1, 0)
  redis.call('DEL', tmpd)
end

local function resolve(member)
  local h = string.sub(member, 15)
  if mode == 'r' then
    h = string.sub(member, 1, 40)
    local value = redis.call('HGET', P .. 'c:' .. h .. ':r', string.sub(member, 42))
    if not value then return nil end
    local p = ratingParts(value)
    if not p then return nil end
    return '~' .. p[7]
  end
  local s = redis.call('HMGET', P .. 'c:' .. h, 'id', 'bot', 'vis', 'first', 'last', 'turns',
    'i', 'ci', 'cw', 'o', 'r', 'up', 'down', 'tx', 'vk')
  if not s[1] or not s[4] then return nil end
  local item = { '~' .. s[1], '~' .. s[2], '~' .. s[3] }
  for i = 4, 14 do item[i] = tonumber(s[i]) end
  item[15] = '~' .. (s[15] or '')
  return item
end

local start = 0
if ARGV[10] ~= '' then
  local had = redis.call('ZSCORE', tmp, ARGV[10])
  redis.call('ZADD', tmp, ARGV[9], ARGV[10])
  local rank = redis.call('ZRANK', tmp, ARGV[10])
  if had then
    redis.call('ZADD', tmp, had, ARGV[10])
    start = rank + 1
  else
    redis.call('ZREM', tmp, ARGV[10])
    start = rank
  end
end

local items, lastScore, lastMember, more = {}, '', '', 0
local idx = start
while more == 0 do
  local batch = redis.call('ZRANGE', tmp, idx, idx + limit, 'WITHSCORES')
  if #batch == 0 then break end
  for i = 1, #batch, 2 do
    local item = resolve(batch[i])
    if item then
      if #items == limit then
        more = 1
        break
      end
      items[#items + 1] = item
      lastMember, lastScore = batch[i], batch[i + 1]
    else
      -- Its conversation expired: drop the stale entry.
      for _, k in ipairs(union) do redis.call('ZREM', k, batch[i]) end
      for _, k in ipairs(downs) do redis.call('ZREM', k, batch[i]) end
    end
  end
  idx = idx + #batch / 2
end
redis.call('DEL', tmp)
local out = { more, '~' .. lastScore, '~' .. lastMember }
for i = 1, #items do out[#out + 1] = items[i] end
return out
`;

/** The oldest record's time, or -1 without records. */
export const OLDEST_SCRIPT: string = `${PRELUDE}
local first = redis.call('ZRANGE', P .. 'rec', 0, 0, 'WITHSCORES')
if #first == 0 then return -1 end
return tonumber(first[2])
`;
